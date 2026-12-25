import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { stripComments } from "./helpers/function-census";
import { countVersion } from "./helpers/migration-state";

const MIGRATIONS = "supabase/migrations";
const UP = readFileSync(`${MIGRATIONS}/0566_no_preference_eligible_availability.sql`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0566_no_preference_eligible_availability.down.sql", "utf8");
const topLevel = (s: string) => stripComments(s).replace(/\$\$[\s\S]*?\$\$/g, "$$$$");
const body = (src: string, name: string) => {
  const i = src.search(new RegExp(`create (or replace )?function public\\.${name}\\(`));
  expect(i, name).toBeGreaterThan(-1);
  return src.slice(i, src.indexOf("\n$$;", i) + 4).replace(/^create function/, "create or replace function");
};
const DIRECT = "create_public_appointment";
const V2 = "create_public_appointment_v2";
const HOLD = "create_public_booking_hold";
const SOURCES: Record<string, string> = {
  [DIRECT]: "0170_public_appointment_command.sql",
  [V2]: "0416_public_practitioner_choice.sql",
  [HOLD]: "0470_booking_steps_and_holds.sql",
};
const ARGS: Record<string, string> = {
  [DIRECT]: "uuid,uuid,uuid,timestamptz,text,text,text",
  [V2]: "uuid,uuid,uuid,timestamptz,text,text,text,uuid",
  [HOLD]: "uuid,uuid,uuid,timestamptz,uuid",
};
const source = (name: string) => body(readFileSync(`${MIGRATIONS}/${SOURCES[name]}`, "utf8"), name);
const SWITCHED_ON = `coalesce(s.practitioner_capacity_booking_enabled, false)
           -- 0566: without capacity mode, either owner switch turns Any available on.
           or (not s.practitioner_capacity_enabled
               and (s.public_practitioner_choice_enabled or s.practitioner_hours_enabled)),`;
const BEFORE = "coalesce(s.practitioner_capacity_booking_enabled, false),";

describe("0566 is shaped like a sealed migration", () => {
  it("is one file, applied before the application change, in its own transaction with a lock timeout, up and down", () => {
    expect(countVersion("0566")).toBe(1);
    expect(UP).toMatch(/^-- ORDER: apply this BEFORE the application change ships$/m);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("redefines exactly three commands and changes no table, trigger, policy, index or row", () => {
    for (const f of [UP, DOWN]) {
      expect([...f.matchAll(/create (?:or replace )?function public\.(\w+)\(/g)].map((m) => m[1])).toEqual([DIRECT, V2, HOLD]);
      expect(topLevel(f)).not.toMatch(/\b(create|drop|alter)\s+(table|trigger|policy|index|type)\b/i);
      expect(topLevel(f)).not.toMatch(/\b(insert\s+into|update\s+public|delete\s+from)\b/i);
    }
  });

  it("each source is still the newest definition below 0566, so nothing newer is overwritten", () => {
    for (const name of [DIRECT, V2, HOLD]) {
      const definers = readdirSync(MIGRATIONS).filter((f) =>
        new RegExp(`create (or replace )?function public\\.${name}\\(`).test(readFileSync(`${MIGRATIONS}/${f}`, "utf8")));
      expect(definers.sort().slice(-2), name).toEqual([SOURCES[name], "0566_no_preference_eligible_availability.sql"]);
    }
  });

  it("every command stays service_role only", () => {
    for (const f of [UP, DOWN]) {
      const c = stripComments(f);
      expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
      for (const name of [DIRECT, V2, HOLD]) {
        expect(revokedRoles(c, name, ARGS[name]!), name).toEqual(REQUIRED_REVOKES);
        expect(grantedRoles(c, name, ARGS[name]!), name).toEqual(["service_role"]);
      }
    }
  });
});

describe("0566 changes only what a switched-on studio does", () => {
  it("the hold and its confirm differ from their sources by one condition, which needs an owner switch", () => {
    for (const name of [V2, HOLD]) {
      const now = body(UP, name);
      expect(now.split(SWITCHED_ON), name).toHaveLength(2);
      expect(now.replace(SWITCHED_ON, BEFORE), name).toBe(source(name));
    }
  });

  it("the command without a hold differs from its source only under individual hours", () => {
    const flag = "not s.practitioner_capacity_enabled and s.practitioner_hours_enabled";
    const now = body(UP, DIRECT);
    expect(now).toContain(flag);
    const restored = now
      .replace("  v_own_hours   boolean; -- 0566\n", "")
      .replace(/,\n +not s\.practitioner_capacity_enabled and s\.practitioner_hours_enabled -- 0566\n( +into v_tz, v_horizon), v_own_hours +-- 0566\n/, "\n$1\n")
      .replace(/ {2}-- 0566 \(HON-146\)[\s\S]*?\n {2}else\n/, "")
      .replace("  );\n  end if;\n  if v_avail <> 'ok' then", "  );\n  if v_avail <> 'ok' then")
      .replace(/\n {2}-- 0566: the resolver's rotation[\s\S]*?\n {2}end if;\n/, "");
    expect(restored).toBe(source(DIRECT));
    expect(now.match(/if v_own_hours then/g)).toHaveLength(2);
  });

  it("asks the one existing resolver, inside the studio lock, and adds no second availability rule", () => {
    const now = body(UP, DIRECT);
    expect(now.indexOf("public.resolve_public_any_available_practitioner(")).toBeGreaterThan(now.indexOf("perform public.acquire_studio_capacity_lock(p_studio_id)"));
    expect(now.indexOf("public.resolve_public_any_available_practitioner(")).toBeLessThan(now.indexOf("insert into public.appointments"));
    expect(UP).not.toMatch(/create (or replace )?function public\.(validate|resolve|public_booking_slot)/);
  });

  it("the down file restores each source verbatim", () => {
    for (const name of [DIRECT, V2, HOLD]) expect(body(DOWN, name), name).toBe(source(name));
  });
});
