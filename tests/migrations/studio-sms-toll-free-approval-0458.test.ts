import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0458")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0458_studio_sms_toll_free_approval.down.sql", "utf8");
const V0217 = readFileSync(`supabase/migrations/${fileForVersion("0217")}`, "utf8");
const V0427 = readFileSync(`supabase/migrations/${fileForVersion("0427")}`, "utf8");

const fn = (sql: string, name: string) => {
  const i = sql.indexOf(`create or replace function public.${name}(`);
  expect(i, name).toBeGreaterThanOrEqual(0);
  return sql.slice(i, sql.indexOf("\n$$;", i));
};
const missingCheck = (sql: string) => {
  const i = sql.indexOf("constraint studio_sms_sender_registrations_missing_ck\n");
  return sql.slice(i, sql.indexOf("between 1 and 300))", i) + "between 1 and 300))".length);
};

describe("0458 a toll-free number is approved by its toll-free verification", () => {
  it("is one file, and opens its own transaction with lock_timeout inside it, up and down", () => {
    expect(countVersion("0458")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each([
    ["resolve_approved_studio_sms_sender", "uuid"],
    ["record_studio_sms_sender_registration", "uuid,uuid,text,text,text,text,timestamptz"],
  ])("revokes %s from all four roles by name and grants it to service_role only", (name, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, name, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, name, args)).toEqual(["service_role"]);
  });

  it("grants no blanket execute, no table privilege, and writes no row", () => {
    const c = stripComments(UP);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(c).not.toMatch(/grant [^;]* on (table )?public\./i);
    const top = c.replace(/\$\$[\s\S]*?\$\$/g, "");
    expect(top).not.toMatch(/\b(update|insert into|delete from)\s+public\./i);
  });

  it("keeps 0427's campaign branch and pause byte for byte, and adds only the toll-free branch", () => {
    const before = fn(V0427, "resolve_approved_studio_sms_sender");
    const after = fn(UP, "resolve_approved_studio_sms_sender");
    const campaignBranch = before.slice(before.indexOf("  select s.messaging_service_sid"), before.lastIndexOf(";"));
    expect(after).toContain(`${campaignBranch}\n  union all\n`);
    const tollFree = after.slice(after.indexOf("union all"));
    expect(tollFree).toContain("s.phone_number ~ '^\\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'");
    expect(tollFree).toContain("r.sender_id = s.id");
    expect(tollFree).toContain("r.phone_number = s.phone_number");
    expect(tollFree).toContain("r.kind = 'toll_free_verification'");
    expect(tollFree).toContain("r.status = 'approved'");
    expect(tollFree).toContain("and not public.studio_sms_paused(p_studio_id)");
  });

  it("the toll-free branch never repeats a sender the campaign branch already returned", () => {
    const tollFree = stripComments(fn(UP, "resolve_approved_studio_sms_sender")).split("union all")[1]!.replace(/\s+/g, " ");
    expect(tollFree).toContain(
      "and not exists (select 1 from public.studio_sms_sender_campaign_bindings b where b.sender_id = s.id and b.studio_id = s.studio_id and b.campaign_status = 'verified' and b.phone_number = s.phone_number and b.messaging_service_sid = s.messaging_service_sid)",
    );
  });

  it("the relaxed check lets only a rejected row carry a reason besides requires_information, which must have one", () => {
    expect(missingCheck(UP).replace(/\s+/g, " ")).toBe(
      "constraint studio_sms_sender_registrations_missing_ck check ((status <> 'requires_information' or missing_information is not null) and (missing_information is null or status in ('requires_information', 'rejected')) and (missing_information is null or length(btrim(missing_information)) between 1 and 300))",
    );
  });

  it("restates 0217's writer with only its input check changed", () => {
    const before = fn(V0217, "record_studio_sms_sender_registration");
    const after = fn(UP, "record_studio_sms_sender_registration");
    const oldCheck = "     or ((p_status = 'requires_information') <> (v_missing is not null))\n";
    expect(before).toContain(oldCheck);
    expect(after).not.toContain(oldCheck);
    expect(after).toContain("or (p_status = 'requires_information' and v_missing is null)");
    expect(after).toContain("or (v_missing is not null and p_status not in ('requires_information', 'rejected'))");
    const strip = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--") && !l.includes("p_status = 'requires_information'") && !l.includes("v_missing is not null and p_status")).join("\n");
    expect(strip(after)).toBe(strip(before));
  });

  it("keeps appointment claims and ambiguous waitlist delivery evidence from 0427 on apply and rollback", () => {
    const historyGate = (sql: string) => {
      const carry = fn(sql, "sms_carry_shared_stops");
      const start = carry.lastIndexOf("if not exists (", carry.indexOf("from public.sms_outbound_messages"));
      expect(start).toBeGreaterThan(-1);
      return carry.slice(start, carry.indexOf("end if;", start));
    };
    const gate = historyGate(V0427);
    expect(gate).toContain("from public.appointments a where a.studio_id = v_studio");
    expect(gate).toContain("m.status = 'unknown'");
    expect(historyGate(UP)).toBe(gate);
    expect(historyGate(DOWN)).toBe(gate);
  });

  it("the rollback refuses while a rejection carries a reason, and restores 0427's resolver and 0217's check and writer", () => {
    expect(DOWN).toContain("0458 down refused: a rejected registration carries a reason");
    expect(fn(DOWN, "resolve_approved_studio_sms_sender")).toBe(fn(V0427, "resolve_approved_studio_sms_sender"));
    expect(fn(DOWN, "record_studio_sms_sender_registration")).toBe(fn(V0217, "record_studio_sms_sender_registration"));
    expect(missingCheck(DOWN)).toBe(missingCheck(V0217));
    for (const name of ["resolve_approved_studio_sms_sender", "record_studio_sms_sender_registration"]) {
      const args = name === "resolve_approved_studio_sms_sender" ? "uuid" : "uuid,uuid,text,text,text,text,timestamptz";
      expect(revokedRoles(stripComments(DOWN), name, args)).toEqual(REQUIRED_REVOKES);
      expect(grantedRoles(stripComments(DOWN), name, args)).toEqual(["service_role"]);
    }
  });
});
