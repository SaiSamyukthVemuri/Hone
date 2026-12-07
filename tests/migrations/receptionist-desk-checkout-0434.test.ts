import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0434: receptionist desk checkout. Source contract; behaviour is proved in tests/db/receptionist-desk-checkout.db.test.ts.
// No isRepoMax pin: other lanes may claim the next numbers, and a pin here goes red in composition.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0434")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0434_receptionist_desk_checkout.down.sql", "utf8");
const ORIGINAL_APPEND_ONLY = readFileSync("supabase/migrations/0187_appointment_settlement.sql", "utf8");

const body = (sql: string, fn: string) => {
  const c = stripComments(sql);
  const start = c.indexOf(`function public.${fn}(`);
  return c.slice(start, c.indexOf("$$;", c.indexOf("as $$", start)));
};

describe("0434 receptionist desk checkout", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0434")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each([
    ["receptionist_visit_checkout", "uuid,uuid"],
    ["receptionist_record_appointment_settlement", "uuid,uuid,text,integer,text,boolean"],
  ])("revokes %s from all four roles by name and grants only authenticated", (fn, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(["authenticated"]);
  });

  it("adds no policy, no table grant and no blanket function grant", () => {
    const c = normalizeSql(stripComments(UP));
    expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(c).not.toMatch(/create policy|grant (select|insert|update|delete|all)/);
  });

  it("both functions refuse anyone who is not an active receptionist of the named studio before reading anything", () => {
    for (const fn of ["receptionist_visit_checkout", "receptionist_record_appointment_settlement"]) {
      const b = body(UP, fn);
      const gate = b.indexOf("receptionist_actor_id(p_studio_id)");
      expect(gate, fn).toBeGreaterThan(-1);
      expect(b.indexOf("raise exception 'not_authorized' using errcode = '42501'"), fn).toBeGreaterThan(gate);
      expect(gate, fn).toBeLessThan(b.indexOf("from public.appointments"));
    }
  });

  it("the desk records only in-person methods at the server quote; waived and still_owes are owner_only; it never retires a card attempt", () => {
    const b = body(UP, "receptionist_record_appointment_settlement");
    expect(b).toContain("p_method not in ('paid_cash', 'paid_e_transfer', 'paid_other_external')");
    expect(b).toContain("if p_method in ('waived', 'still_owes') then");
    expect(b).toContain("if v_quoted <> p_seen_amount_cents then");
    expect(b).toMatch(/values \(p_studio_id, p_appointment_id, p_method, v_quoted, v_quoted, v_receptionist, v_note\)/);
    expect(b).not.toMatch(/retire_ready_card_attempts|recorded_by_practitioner_id|is_studio_owner/);
  });

  it("exactly one recorder, each fenced to the row's studio; append-only covers the new column and otherwise matches 0187", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("check(num_nonnulls(recorded_by_practitioner_id,recorded_by_receptionist_id)= 1)");
    expect(c).toContain("foreign key(recorded_by_receptionist_id,studio_id)references public.studio_receptionists(id,studio_id)on delete restrict");
    const now = body(UP, "appointment_settlements_append_only");
    const was = body(ORIGINAL_APPEND_ONLY, "appointment_settlements_append_only");
    expect(now.replace(/\s+or new\.recorded_by_receptionist_id is distinct from old\.recorded_by_receptionist_id/, "").replace(/\s+/g, " "))
      .toBe(was.replace("create or replace function", "create or replace function").replace(/\s+/g, " "));
  });

  it("the rollback refuses once a receptionist has recorded a payment, and restores 0187's append-only body", () => {
    expect(DOWN).toMatch(/recorded_by_receptionist_id is not null\) then\s+raise exception '0434 rollback/);
    expect(body(DOWN, "appointment_settlements_append_only").replace(/\s+/g, " ")).toBe(body(ORIGINAL_APPEND_ONLY, "appointment_settlements_append_only").replace(/\s+/g, " "));
    expect(DOWN).toContain("alter column recorded_by_practitioner_id set not null");
  });
});
