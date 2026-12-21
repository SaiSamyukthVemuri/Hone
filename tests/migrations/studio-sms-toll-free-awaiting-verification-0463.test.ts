import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0463")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0463_studio_sms_toll_free_awaiting_verification.down.sql", "utf8");
const V0191 = readFileSync(`supabase/migrations/${fileForVersion("0191")}`, "utf8");
const V0429 = readFileSync(`supabase/migrations/${fileForVersion("0429")}`, "utf8");
const TOLL_FREE = "'^\\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'";

const fn = (sql: string, name: string) => {
  const i = sql.indexOf(`create or replace function public.${name}(`);
  expect(i, name).toBeGreaterThanOrEqual(0);
  return sql.slice(i, sql.indexOf("\n$$;", i));
};
const guardTransitions = (sql: string) => {
  const body = fn(sql, "studio_sms_senders_transition_guard");
  return body.slice(body.indexOf("if not ("), body.indexOf(") then", body.indexOf("if not (")));
};

describe("0463 a toll-free number waits for its verification outside the lease, and starts on its approval", () => {
  it("has a unique version and the expected filename, and opens its own transaction with lock_timeout inside it, up and down", () => {
    expect(fileForVersion("0463")).toBe("0463_studio_sms_toll_free_awaiting_verification.sql");
    expect(countVersion("0463")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each([
    ["park_studio_sms_toll_free_for_verification", "uuid,text,integer,text,text,text"],
    ["activate_verified_studio_sms_sender", "uuid,uuid,text"],
    ["studio_sms_campaign_sweep_batch", "integer"],
  ])("revokes %s from all four roles by name and grants it to service_role only", (name, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, name, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, name, args)).toEqual(["service_role"]);
  });

  it("grants no blanket execute or table privilege and writes no row outside a function", () => {
    const c = stripComments(UP);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(c).not.toMatch(/grant [^;]* on (table )?public\./i);
    const top = c.replace(/\$\$[\s\S]*?\$\$/g, "");
    expect(top).not.toMatch(/\b(update|insert into|delete from)\s+public\./i);
  });

  it("the guard adds exactly three moves to 0191's, and is otherwise 0191's with carrier_verified_at write-once", () => {
    const before = guardTransitions(V0191);
    const after = guardTransitions(UP);
    expect(after).toContain("(old.status = 'provisioning' and new.status in ('active', 'awaiting_verification', 'error', 'releasing'))");
    expect(after).toContain("(old.status = 'awaiting_verification' and new.status in ('active', 'releasing'))");
    const normalize = (s: string) =>
      s.replace("'active', 'awaiting_verification', 'error'", "'active', 'error'").split("\n").filter((l) => !l.includes("old.status = 'awaiting_verification'")).join("\n");
    expect(normalize(after)).toBe(before);
    const writeOnce = "  if old.carrier_verified_at is not null\n     and new.carrier_verified_at is distinct from old.carrier_verified_at then";
    expect(fn(UP, "studio_sms_senders_transition_guard")).toContain(writeOnce);
    expect(fn(UP, "studio_sms_senders_transition_guard").replace(/  if old\.carrier_verified_at[\s\S]*?end if;\n\n/, "").replace(guardTransitions(UP), "")).toBe(
      fn(V0191, "studio_sms_senders_transition_guard").replace(guardTransitions(V0191), ""),
    );
  });

  it("awaiting_verification must hold the number, both SIDs and the provisioned time, and be toll-free; carrier approval proves only a toll-free active", () => {
    const c = stripComments(UP).replace(/\s+/g, " ");
    expect(c).toContain(
      "check ( status <> 'awaiting_verification' or ( phone_number is not null and phone_number_sid is not null and messaging_service_sid is not null and provisioned_at is not null and phone_number ~ " + TOLL_FREE + " ) )",
    );
    expect(c).toContain("check ( carrier_verified_at is null or phone_number ~ " + TOLL_FREE + " )");
    expect(c).toContain("and (last_test_ok_at is not null or carrier_verified_at is not null)");
  });

  it("park is lease-fenced and toll-free only; activation requires an approved toll_free_verification for that sender and number", () => {
    const park = stripComments(fn(UP, "park_studio_sms_toll_free_for_verification"));
    expect(park).toContain("if v_row.provisioning_lease_generation <> p_lease_generation then\n    return 'lease_lost';");
    expect(park).toContain("return 'not_toll_free';");
    expect(park).not.toMatch(/last_test_ok_at\s*=/);
    const act = stripComments(fn(UP, "activate_verified_studio_sms_sender")).replace(/\s+/g, " ");
    expect(act).toContain("r.sender_id = v_row.id and r.phone_number = v_row.phone_number and r.kind = 'toll_free_verification' and r.status = 'approved'");
    expect(act).toContain("if v_row.status <> 'awaiting_verification' then return 'sender_changed';");
    expect(act).not.toMatch(/last_test_ok_at\s*=/);
  });

  it("the sweep batch differs from 0429's only by also picking awaiting_verification senders", () => {
    const before = stripComments(fn(V0429, "studio_sms_campaign_sweep_batch"));
    const after = stripComments(fn(UP, "studio_sms_campaign_sweep_batch"));
    expect(after.replace("where s.status in ('active', 'awaiting_verification')", "where s.status = 'active'")).toBe(before);
  });

  it("the rollback refuses while a sender depends on 0463, and restores 0191's guard and 0429's sweep batch byte for byte", () => {
    expect(DOWN).toContain("0463 down refused: a sender is awaiting_verification");
    expect(DOWN).toContain("0463 down refused: a sender is active on its carrier approval alone");
    expect(DOWN).toContain("0463 down refused: a suspended sender depends on carrier approval");
    expect(fn(DOWN, "studio_sms_senders_transition_guard")).toBe(fn(V0191, "studio_sms_senders_transition_guard"));
    expect(fn(DOWN, "studio_sms_campaign_sweep_batch")).toBe(fn(V0429, "studio_sms_campaign_sweep_batch"));
    expect(DOWN).toContain("drop function if exists public.park_studio_sms_toll_free_for_verification(uuid, text, integer, text, text, text);");
    expect(DOWN).toContain("drop function if exists public.activate_verified_studio_sms_sender(uuid, uuid, text);");
    expect(DOWN).toContain("drop column if exists carrier_verified_at;");
    expect(revokedRoles(stripComments(DOWN), "studio_sms_campaign_sweep_batch", "integer")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(stripComments(DOWN), "studio_sms_campaign_sweep_batch", "integer")).toEqual(["service_role"]);
  });
});
