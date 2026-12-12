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
