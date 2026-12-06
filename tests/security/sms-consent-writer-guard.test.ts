import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// 0409 / 0410 SOURCE GUARD. Studio members never create SMS consent and never clear a STOP. The database already refuses their own
// session (0211's guard; the two ledgers are RLS-forced with every privilege revoked). This pins the other door: no studio-session code
// (app/(app)/**, which runs for a signed-in member) writes consent or opt-out evidence through a service_role client, or calls the
// ledger writers. The only ledger writers are the public booking action (record_sms_consent) and the signed inbound webhook
// (record_sms_keyword). A practitioner-recorded waitlist attestation uses its own 0208 command and is not a write matched here.

const ROOT = "app/(app)";
const LEDGER_WRITERS = /\.rpc\(\s*["'](record_sms_consent|record_sms_keyword|record_sms_provider_stop)["']/;
// 0428: the client's own waitlist re-consent record (and the attempt that precedes it). A third evidence writer, held to the same rules.
const RECONSENT_WRITERS = /\.rpc\(\s*["'](record_waitlist_sms_reconsent|begin_waitlist_sms_reconsent)["']/;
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
      .filter((path) => /\b(beginReconsent|recordReconsent)\b/.test(readFileSync(path, "utf8")))
      .sort();
    // The client's own link only: the page logic, reached from the public app/waitlist-texts actions.
    expect(storeUsers).toEqual(["lib/waitlist/sms-reconsent.ts"]);
    expect(RECONSENT_WRITERS.test(`admin.rpc("record_waitlist_sms_reconsent", {})`)).toBe(true);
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
    // HON-93: the client's own submit on a renewal link is the third writer; it is public (no studio session) and lives outside app/(app).
    expect(storeUsers).toEqual(["app/api/twilio/inbound-sms/route.ts", "app/book/[slug]/actions.ts", "app/text-consent/[token]/actions.ts"]);
  });
});
