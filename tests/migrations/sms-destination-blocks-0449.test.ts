import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0449")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0449_sms_destination_blocks.down.sql", "utf8");

describe("0449 SMS destination blocks", () => {
  it("is the repository max and one file", () => {
    expect(countVersion("0449")).toBe(1);
    expect(isRepoMax("0449")).toBe(true);
  });

  it("opens its own transaction and arms lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("revokes the digest helper from all four roles and grants it to none", () => {
    const c = stripComments(UP);
    expect(revokedRoles(c, "sms_destination_digest", "text")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, "sms_destination_digest", "text")).toEqual([]);
  });

  it.each([
    ["record_sms_destination_block", "uuid,text"],
    ["sms_destination_blocked", "uuid,text,text"],
  ])("revokes %s from all four roles by name and grants service_role only", (fn, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(["service_role"]);
  });

  it("closes the table to every API role: RLS forced, no policy, no table grant", () => {
    const c = normalizeSql(stripComments(UP));
    expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(c).toContain("alter table public.sms_destination_blocks enable row level security;");
    expect(c).toContain("alter table public.sms_destination_blocks force row level security;");
    expect(c).toContain("revoke all on public.sms_destination_blocks from public,anon,authenticated,service_role;");
    expect(c).not.toMatch(/create policy/);
    expect(c).not.toMatch(/grant [a-z, ]+ on (table )?public\.sms_destination_blocks/);
  });

  it("stores no phone number: the destination is a sha256 hex digest", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("check(destination_digest ~ '^[0-9a-f]{64}$')");
    const table = c.slice(c.indexOf("create table public.sms_destination_blocks"), c.indexOf("alter table public.sms_destination_blocks"));
    expect(table).not.toMatch(/\b(phone|destination|client_id|appointment_id)\s+text\b/);
  });

  it("blocks only on a ledger row that already records 30034 as undelivered or failed, and takes no destination argument", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("v_row.provider_error_code is distinct from 30034");
    expect(c).toContain("v_row.status not in('undelivered','failed')");
    expect(c).toMatch(/create function public\.record_sms_destination_block\(p_message_id uuid,p_sender_key text\)/);
  });

  it("touches no consent or opt-out field", () => {
    expect(stripComments(UP)).not.toMatch(/sms_consent_at|sms_opted_out_at|sms_opt_out/);
  });

  it("the rollback drops the three commands and the table", () => {
    const c = normalizeSql(stripComments(DOWN));
    expect(c).toContain("drop function if exists public.sms_destination_blocked(uuid,text,text);");
    expect(c).toContain("drop function if exists public.record_sms_destination_block(uuid,text);");
    expect(c).toContain("drop function if exists public.sms_destination_digest(text);");
    expect(c).toContain("drop table if exists public.sms_destination_blocks;");
  });
});
