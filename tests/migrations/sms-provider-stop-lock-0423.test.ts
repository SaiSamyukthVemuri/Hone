import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const KEY = "pg_catalog.hashtextextended('sms_keyword:' || v_phone, 0)";
const body = (sql: string, name: string) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf("\n$$;", start));
};
const locks = (src: string) => [...src.matchAll(/pg_advisory_xact_lock\(([^;]*)\);/g)].map((m) => m[1]);

describe("0423: the hashed STOP writers keep one phone-wide lock", () => {
  const sql = readFileSync("supabase/migrations/0423_studio_sms_sender_for_send.sql", "utf8");
  it("record_sms_keyword takes the phone-wide key", () => {
    expect(new Set(locks(body(sql, "record_sms_keyword")))).toEqual(new Set([KEY]));
  });
  it("the 21610 provider-STOP writer takes the same key, before it reads the ledger", () => {
    const writer = body(sql, "record_sms_provider_stop");
    expect(locks(writer)).toEqual([KEY]);
    expect(writer.indexOf("pg_advisory_xact_lock")).toBeLessThan(writer.indexOf("from public.sms_keyword_events k"));
  });
  it("no later migration on this branch redefines the provider-STOP writer with another key", () => {
    for (const f of readdirSync("supabase/migrations").filter((n) => n > "0423")) {
      const s = readFileSync(`supabase/migrations/${f}`, "utf8");
      if (!s.includes("create or replace function public.record_sms_provider_stop(")) continue;
      expect(locks(body(s, "record_sms_provider_stop")), f).toEqual([KEY]);
    }
  });
});
