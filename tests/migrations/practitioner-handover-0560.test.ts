import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCensus, stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0560")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0560_practitioner_handover.down.sql", "utf8");
const UP_CODE = stripComments(UP);

function liveBody(name: string): string {
  const dir = "supabase/migrations";
  const census = buildCensus(
    readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((n) => ({ name: n, sql: readFileSync(`${dir}/${n}`, "utf8") })),
  );
  const live = [...census.functions.values()].filter((d) => d.schema === "public" && d.name === name);
  expect(live).toHaveLength(1);
  return normalizeSql(live[0].body);
}

describe("0560 practitioner handover", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0560")).toBe(true);
  });

  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0560")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("the command is revoked from public, anon, authenticated and service_role by name and granted to authenticated only", () => {
    expect(revokedRoles(UP_CODE, "hand_over_appointment", "uuid, uuid, uuid, uuid, uuid")).toEqual([
      "anon",
      "authenticated",
      "public",
      "service_role",
    ]);
    expect(grantedRoles(UP_CODE, "hand_over_appointment", "uuid, uuid, uuid, uuid, uuid")).toEqual(["authenticated"]);
    expect(UP_CODE).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("no role can write the log; only owners read it, under row-level security", () => {
    const c = normalizeSql(UP_CODE);
    expect(c).toContain("alter table public.appointment_handovers enable row level security;");
    expect(c).toContain("revoke all on public.appointment_handovers from public,anon,authenticated,service_role;");
    expect(c.match(/grant [^;]* on public\.appointment_handovers[^;]*;/g)).toEqual([
      "grant select on public.appointment_handovers to authenticated;",
    ]);
    expect(c).toContain("using(public.is_studio_owner(appointment_handovers.studio_id))");
  });

  it("resolves its actor from auth.uid(), takes the move command's lock order, and writes the change, log, audit and owner notification together", () => {
    const body = liveBody("hand_over_appointment");
    expect(body).toContain("v_uid uuid := auth.uid()");
    expect(body).toContain("where pr.user_id = v_uid and pr.studio_id = p_studio_id and pr.active = true");
    const studioLock = body.indexOf("for update;");
    const capacityLock = body.indexOf("perform public.acquire_studio_capacity_lock(p_studio_id);");
    const validator = body.indexOf("public.validate_appointment_availability(");
    const update = body.indexOf("update public.appointments");
    const log = body.indexOf("insert into public.appointment_handovers");
    const audit = body.indexOf("insert into public.appointment_audit");
    const note = body.indexOf("insert into public.practitioner_notifications");
    expect(studioLock).toBeGreaterThan(0);
    expect(studioLock).toBeLessThan(capacityLock);
    expect(capacityLock).toBeLessThan(validator);
    expect(validator).toBeLessThan(update);
    expect(update).toBeLessThan(log);
    expect(log).toBeLessThan(audit);
    expect(audit).toBeLessThan(note);
    expect(body).not.toMatch(/\bemail\b/);
    expect(body).not.toMatch(/clients\b/);
  });

  it("the down file drops only what 0560 added", () => {
    const c = stripComments(DOWN);
    expect(c).toMatch(/drop function if exists public\.hand_over_appointment\(uuid, uuid, uuid, uuid, uuid\);/);
    expect(c).toMatch(/drop table if exists public\.appointment_handovers;/);
    expect(c).not.toMatch(/create or replace function/);
  });
});
