import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { countVersion } from "./helpers/migration-state";
const ROOT = process.cwd();
const UP = readFileSync(path.join(ROOT, "supabase/migrations/0476_waitlist_texts_agreement_sender.sql"), "utf8");
const DOWN = readFileSync(path.join(ROOT, "supabase/rollbacks/0476_waitlist_texts_agreement_sender.down.sql"), "utf8");
const code = (sql: string) => sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const FN = "public.waitlist_sms_texts_agreement_sender(uuid, uuid)";
describe("0476 up", () => {
  // The current maximum's own test may pin this; it is the one place, and it moves on with the next migration (CLAUDE.md section 2).
  it("has one migration file at version 0476", () => {
    expect(countVersion("0476")).toBe(1);
  });
  it("opens its own transaction with a local lock timeout", () => {
    expect(code(UP)).toMatch(/^begin;\n\nset local lock_timeout = '5s';/m);
    expect(code(UP).trimEnd().endsWith("commit;")).toBe(true);
  });
  it("is service_role only: revoked from public, anon and authenticated by name, granted to service_role", () => {
    for (const role of ["public", "anon", "authenticated"]) expect(UP).toContain(`revoke execute on function ${FN} from ${role};`);
    expect(UP).toContain(`grant execute on function ${FN} to service_role;`);
    expect(code(UP).match(/\bgrant /g)).toHaveLength(1);
  });
  it("reads only: one stable security-definer function with a pinned search path, and no write", () => {
    expect(code(UP)).toMatch(/stable\s+security definer\s+set search_path = pg_catalog, pg_temp/);
    expect(code(UP)).not.toMatch(/\b(insert|update|delete|truncate|alter table|create table|drop)\b/i);
  });
  it("answers the latest choice's number only when that choice is texts", () => {
    expect(code(UP)).toContain("case when latest.choice = 'texts' then latest.sender_e164 else 'email_only' end");
    expect(code(UP)).toContain("order by r.verified_at desc, r.id desc");
  });
  it("leaves 0428 untouched", () => {
    expect(code(UP)).not.toMatch(/create or replace function public\.waitlist_sms_reconsent_/);
  });
});
describe("0476 down", () => {
  it("locks choices and pauses until the reader is dropped and fails closed on unknown pause state", () => {
    const guard = code(DOWN).split("drop function")[0];
    expect(guard).toContain("lock table public.waitlist_sms_reconsent_events in access exclusive mode;");
    expect(guard).toContain("lock table public.studio_sms_pause_events in share mode;");
    expect(guard).toContain("order by r.studio_id, r.entry_id, r.verified_at desc, r.id desc");
    expect(guard).toMatch(/l.choice = 'texts'\s+and public.studio_sms_paused\(l.studio_id\) is not true/);
    expect(guard).toContain("errcode = '55000'");
  });
  it("drops only the function, inside its own transaction", () => {
    expect(code(DOWN)).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
    expect(code(DOWN)).toContain(`drop function if exists ${FN};`);
    expect(code(DOWN).match(/\bdrop /g)).toHaveLength(1);
  });
});
