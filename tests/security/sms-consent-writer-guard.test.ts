import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
const ROOT = "app/(app)";
const LEDGER_WRITERS = /(\.rpc\(|\brpcAcrossStackSignatures\(\s*\w+\s*,)\s*["'](record_sms_consent|record_sms_keyword|record_sms_provider_stop)["']/;
const RECONSENT_WRITERS = /\.rpc\(\s*["'](record_waitlist_sms_reconsent|begin_waitlist_sms_reconsent|record_waitlist_sms_email_only)["']/;
const EVIDENCE_WRITE = /\.(update|insert|upsert)\(\s*\{[^}]*\b(sms_consent_[a-z_]+|sms_opted_out_at|sms_opt_out_source)\b/;
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}
describe("studio-session code writes no SMS consent or opt-out evidence", () => {
  const sources = files(ROOT).map((path) => ({ path, text: readFileSync(path, "utf8") }));
  it("scans a real tree", () => {
    expect(sources.length).toBeGreaterThan(50);
  });
  it("no app/(app) module calls record_sms_consent or record_sms_keyword", () => {
    expect(sources.filter((s) => LEDGER_WRITERS.test(s.text)).map((s) => s.path)).toEqual([]);
  });
  it("no app/(app) module writes 0428 re-consent evidence, and only its store calls the writers", () => {
    expect(sources.filter((s) => RECONSENT_WRITERS.test(s.text)).map((s) => s.path)).toEqual([]);
    const callers = [...files("app"), ...files("lib")].filter((path) => RECONSENT_WRITERS.test(readFileSync(path, "utf8"))).sort();
    expect(callers).toEqual(["lib/sms/waitlist-reconsent-store.ts"]);
    const storeUsers = [...files("app"), ...files("lib")]
      .filter((path) => /from "@\/lib\/sms\/waitlist-reconsent-store"/.test(readFileSync(path, "utf8")))
      .filter((path) => /\b(beginReconsent|recordReconsent|recordEmailOnly)\b/.test(readFileSync(path, "utf8")))
      .sort();
    expect(storeUsers).toEqual(["lib/waitlist/sms-reconsent.ts"]);
    expect(RECONSENT_WRITERS.test(`admin.rpc("record_waitlist_sms_reconsent", {})`)).toBe(true);
    expect(RECONSENT_WRITERS.test(`admin.rpc("record_waitlist_sms_email_only", {})`)).toBe(true);
  });
  it("no app/(app) module updates or inserts sms_consent_* / sms_opted_out_at / sms_opt_out_source", () => {
    expect(sources.filter((s) => EVIDENCE_WRITE.test(s.text)).map((s) => s.path)).toEqual([]);
  });
  it("the patterns do match the shapes they forbid (non-vacuity)", () => {
    expect(LEDGER_WRITERS.test(`admin.rpc("record_sms_consent", {})`)).toBe(true);
    expect(LEDGER_WRITERS.test(`admin.rpc('record_sms_keyword', {})`)).toBe(true);
    expect(EVIDENCE_WRITE.test(`admin.from("clients").update({ sms_opted_out_at: null })`)).toBe(true);
    expect(EVIDENCE_WRITE.test(`admin.from("clients").insert({ name, sms_consent_at: now })`)).toBe(true);
    expect(EVIDENCE_WRITE.test(`admin.from("clients").update({ name })`)).toBe(false);
  });
  it("the ledger writers are called only from the public booking action and the signed inbound webhook", () => {
    const callers = [...files("app"), ...files("lib")]
      .filter((path) => LEDGER_WRITERS.test(readFileSync(path, "utf8")))
      .sort();
    expect(callers).toEqual(["lib/sms/consent-ledger-store.ts"]);
    const storeUsers = [...files("app"), ...files("lib")]
      .filter((path) => /from "@\/lib\/sms\/consent-ledger-store"/.test(readFileSync(path, "utf8")))
      .filter((path) => /\b(recordSmsConsent|recordSmsKeyword)\b/.test(readFileSync(path, "utf8")))
      .sort();
    expect(storeUsers).toEqual(["app/api/twilio/inbound-sms/route.ts", "app/book/[slug]/actions.ts", "app/text-consent/[token]/actions.ts"]);
  });
});
