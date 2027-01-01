import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0449")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0449_sms_destination_blocks.down.sql", "utf8");

describe("0449 SMS destination blocks", () => {
  it("is one file", () => {
    expect(countVersion("0449")).toBe(1);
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
    ["note_sms_send_destination", "uuid,text,text"],
    ["record_sms_destination_block", "uuid"],
    ["sms_destination_blocked", "uuid,text,text"],
  ])("revokes %s from all four roles by name and grants service_role only", (fn, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(["service_role"]);
  });

  it.each([
    ["sms_destination_erase_for_number", "uuid,text"],
    ["clients_erase_sms_destination", ""],
    ["new_client_waitlist_entries_erase_sms_destination", ""],
  ])("revokes the retention function %s from all four roles and grants it to none", (fn, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual([]);
  });

  it.each(["sms_destination_blocks", "sms_send_destinations"])(
    "closes %s to every API role: RLS on, no policy, no table grant",
    (table) => {
      const c = normalizeSql(stripComments(UP));
      expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
      expect(c).toContain(`alter table public.${table} enable row level security;`);
      expect(c).toContain(`revoke all on public.${table} from public,anon,authenticated,service_role;`);
      expect(c).not.toMatch(/create policy/);
      expect(c).not.toMatch(new RegExp(`grant [a-z, ]+ on (table )?public\\.${table}\\b`));
    },
  );

  it.each([
    ["sms_destination_blocks", "alter table public.sms_destination_blocks"],
    ["sms_send_destinations", "create index sms_send_destinations_studio_digest_idx"],
  ])("%s stores no phone number: the destination is a sha256 hex digest", (table, next) => {
    const c = normalizeSql(stripComments(UP));
    const body = c.slice(c.indexOf(`create table public.${table}`), c.indexOf(next));
    expect(body).toContain("check(destination_digest ~ '^[0-9a-f]{64}$')");
    expect(body).not.toMatch(/\b(phone|destination|client_id|appointment_id)\s+text\b/);
  });

  it("blocks only on a ledger row that already records 30034 as undelivered or failed, for the pair noted at send time", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("v_row.provider_error_code is distinct from 30034");
    expect(c).toContain("v_row.status not in('undelivered','failed')");
    expect(c).toMatch(/create function public\.record_sms_destination_block\(p_message_id uuid\)returns text/);
    const fn = c.slice(c.indexOf("create function public.record_sms_destination_block"), c.indexOf("create function public.sms_destination_blocked"));
    expect(fn).toContain("left join public.sms_send_destinations d on d.message_id = m.id and d.studio_id = m.studio_id");
    expect(fn).not.toMatch(/public\.(clients|appointments|new_client_waitlist_entries)\b/);
  });

  it("erases blocks and send notes when a client is deleted or a waitlist entry is deleted or removed", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("create trigger clients_erase_sms_destination after delete on public.clients");
    expect(c).toContain(
      "create trigger new_client_waitlist_entries_erase_sms_destination after delete or update of status on public.new_client_waitlist_entries",
    );
  });

  it("touches no consent or opt-out field", () => {
    expect(stripComments(UP)).not.toMatch(/sms_consent_at|sms_opted_out_at|sms_opt_out/);
  });

  it("indexes blocks by studio and digest for the erase path", () => {
    expect(normalizeSql(stripComments(UP))).toContain(
      "create index sms_destination_blocks_studio_digest_idx on public.sms_destination_blocks(studio_id,destination_digest);",
    );
  });

  it("the rollback refuses (55000) while blocks exist unless hone.confirm_0449_block_count names the exact total", () => {
    const c = stripComments(DOWN);
    expect(c).toMatch(/current_setting\('hone\.confirm_0449_block_count', true\) is distinct from v_total::text/);
    expect(c).toMatch(/errcode = '55000'/);
    expect(c.indexOf("hone.confirm_0449_block_count")).toBeLessThan(c.indexOf("drop table if exists public.sms_destination_blocks"));
  });

  it("the rollback drops both triggers, every function and both tables", () => {
    const c = normalizeSql(stripComments(DOWN));
    for (const stmt of [
      "drop trigger if exists new_client_waitlist_entries_erase_sms_destination on public.new_client_waitlist_entries;",
      "drop trigger if exists clients_erase_sms_destination on public.clients;",
      "drop function if exists public.new_client_waitlist_entries_erase_sms_destination();",
      "drop function if exists public.clients_erase_sms_destination();",
      "drop function if exists public.sms_destination_erase_for_number(uuid,text);",
      "drop function if exists public.sms_destination_blocked(uuid,text,text);",
      "drop function if exists public.record_sms_destination_block(uuid);",
      "drop function if exists public.note_sms_send_destination(uuid,text,text);",
      "drop function if exists public.sms_destination_digest(text);",
      "drop table if exists public.sms_send_destinations;",
      "drop table if exists public.sms_destination_blocks;",
    ]) {
      expect(c).toContain(stmt);
    }
  });
});
