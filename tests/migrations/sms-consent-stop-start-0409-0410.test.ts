import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(p, "utf8");
const fn = (sql: string) => {
  const start = sql.indexOf("create or replace function public.claim_waitlist_invitation_sms(");
  expect(start, "function not found").toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("\n$$;", start) + "\n$$;".length);
};
const ORIGINAL_SELECT = `  select e.phone, e.sms_consent_at, e.sms_opted_out_at, e.mobile_verified_at
    into v_entry`;
const NEW_SELECT = `  select e.phone,
         case when e.sms_consent_text_version is null then null else e.sms_consent_at end as sms_consent_at,
         e.sms_opted_out_at, e.mobile_verified_at
    into v_entry`;
describe("0410: claim_waitlist_invitation_sms is 0207's body with one change", () => {
  const original = fn(read("supabase/migrations/0207_sms_invitation_claim_serialized.sql"));
  it("0410's body equals 0207's with the single select substituted", () => {
    expect(original).toContain(ORIGINAL_SELECT);
    expect(fn(read("supabase/migrations/0410_sms_stop_start_ledger.sql"))).toBe(original.replace(ORIGINAL_SELECT, NEW_SELECT));
  });
  it("the 0410 down file restores 0207's body verbatim", () => {
    expect(fn(read("supabase/rollbacks/0410_sms_stop_start_ledger.down.sql"))).toBe(original);
  });
  it("both migrations open their own transaction with a lock timeout", () => {
    for (const f of ["0409_sms_consent_ledger.sql", "0410_sms_stop_start_ledger.sql"]) {
      const sql = read(`supabase/migrations/${f}`);
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
});
describe("0410: every STOP writer serializes on the same per-phone lock", () => {
  const sql = read("supabase/migrations/0410_sms_stop_start_ledger.sql");
  const body = (name: string) => {
    const start = sql.indexOf(`create or replace function public.${name}(`);
    expect(start, name).toBeGreaterThan(-1);
    return sql.slice(start, sql.indexOf("\n$$;", start));
  };
  const locks = (src: string) => [...src.matchAll(/pg_advisory_xact_lock\(([^;]*)\);/g)].map((m) => m[1]);
  const KEY = "pg_catalog.hashtextextended('sms_keyword:' || v_phone, 0)";
  it("record_sms_keyword takes the phone-wide key", () => {
    expect(new Set(locks(body("record_sms_keyword")))).toEqual(new Set([KEY]));
  });
  it("the 21610 provider-STOP writer takes the same key, before it reads the ledger", () => {
    const writer = body("record_sms_provider_stop");
    expect(locks(writer)).toEqual([KEY]);
    expect(writer.indexOf("pg_advisory_xact_lock")).toBeLessThan(writer.indexOf("from public.sms_keyword_events"));
  });
});
describe("0410: STOP holds (Codex 4900936200)", () => {
  const up = read("supabase/migrations/0410_sms_stop_start_ledger.sql");
  const down = read("supabase/rollbacks/0410_sms_stop_start_ledger.down.sql");
  const SIG = "public.record_sms_stop_holds(text, timestamptz, uuid[], uuid[])";
  it("the holds table stores no number, is RLS-forced, revoked from every API role, and goes with its row on erasure", () => {
    const table = up.slice(up.indexOf("create table if not exists public.sms_stop_holds ("), up.indexOf("create index if not exists sms_stop_holds_client_idx"));
    expect(table).not.toMatch(/phone/);
    expect(table).toContain("references public.clients (id) on delete cascade");
    expect(table).toContain("references public.new_client_waitlist_entries (id) on delete cascade");
    expect(up).toContain("alter table public.sms_stop_holds force row level security;");
    expect(up).toContain("revoke all on public.sms_stop_holds from public, anon, authenticated, service_role;");
  });
  it("deduplicates replayed holds without discarding distinct fallback stamp times", () => {
    expect(up).toMatch(/constraint sms_stop_holds_client_unique unique \(message_sid, client_id, held_at\)/);
    expect(up).toMatch(/constraint sms_stop_holds_entry_unique unique \(message_sid, entry_id, held_at\)/);
  });
  it("the writer is revoked from every role by name and granted to service_role only", () => {
    expect(up).toContain(`revoke all privileges on function ${SIG} from public, anon, authenticated, service_role;`);
    expect(up).toContain(`grant execute on function ${SIG} to service_role;`);
    expect(up).toContain(`'${SIG}'`);
  });
  it("the facts reader counts a hold until the ledger records its MessageSid, and a hold explains the stamp it wrote", () => {
    expect(up).toContain("and not exists (select 1 from public.sms_keyword_events k where k.kind = 'stop' and k.message_sid = h.message_sid)");
    expect(up).toContain("'sender', null, 'last_stop_at', hh.held_at, 'last_start_at', null, 'stop_stands', true,");
    expect(up).toContain("where h.message_sid = s.message_sid\n                                            and date_trunc('milliseconds', h.held_at) = date_trunc('milliseconds', p_row_stop_at)");
  });
  it("the down file drops the writer and the table", () => {
    expect(down).toContain("drop function if exists public.record_sms_stop_holds(text, timestamptz, uuid[], uuid[]);");
    expect(down).toContain("drop table if exists public.sms_stop_holds;");
    expect(down).toContain("drop function if exists public.sms_stop_holds_guard();");
  });
});
