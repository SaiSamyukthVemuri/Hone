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
    expect(storeUsers).toEqual(["app/api/twilio/inbound-sms/route.ts", "app/book/[slug]/actions.ts"]);
  });
});

// HON-93 (Sam, 6 Dec; privacy review 2.1.4): the studio OWNER's number-setup consent is a separate record from any client's SMS consent.
// Its own table (0425 studio_sms_sender_owner_consents), its own single writer, never sms_consent_events or the STOP/START ledger.
describe("the owner number-setup consent has one writer of its own", () => {
  const OWNER_WRITER = /\.rpc\(\s*["']record_studio_sms_sender_owner_consent["']/;
  const DIRECT_TABLE = /\.from\(\s*["']studio_sms_sender_owner_consents["']/;
  const tree = [...files("app"), ...files("lib")].map((path) => ({ path, text: readFileSync(path, "utf8") }));
  const SQL = readFileSync("supabase/migrations/0425_studio_sms_sender_owner_consents.sql", "utf8");
  const code = SQL.split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");

  it("only lib/sms/owner-consent.ts calls the writer, and only the picker actions build it; nothing touches the table directly", () => {
    expect(tree.filter((s) => OWNER_WRITER.test(s.text)).map((s) => s.path)).toEqual(["lib/sms/owner-consent.ts"]);
    expect(tree.filter((s) => /\bcreateOwnerConsentRecorder\(/.test(s.text)).map((s) => s.path).sort()).toEqual([
      "app/(app)/settings/integrations/text-messaging/actions.ts",
      "lib/sms/owner-consent.ts",
    ]);
    expect(tree.filter((s) => DIRECT_TABLE.test(s.text)).map((s) => s.path)).toEqual([]);
    expect(OWNER_WRITER.test(`admin.rpc("record_studio_sms_sender_owner_consent", {})`)).toBe(true);
  });

  it("the owner writer never reaches the client ledger, and the client ledger writers never reach the owner table", () => {
    const owner = readFileSync("lib/sms/owner-consent.ts", "utf8");
    expect(owner).not.toMatch(LEDGER_WRITERS);
    expect(owner).not.toMatch(/sms_consent_events|sms_keyword_events/);
    expect(code).not.toMatch(/sms_consent_events|sms_keyword_events|record_sms_consent|record_sms_keyword/);
  });

  it("0425: its own table, RLS on, every privilege revoked, append-only, one definer writer for service_role only, owner check inside, no phone", () => {
    expect(code).toMatch(/create table public\.studio_sms_sender_owner_consents/);
    expect(code).toMatch(/alter table public\.studio_sms_sender_owner_consents enable row level security/);
    expect(code).toMatch(/alter table public\.studio_sms_sender_owner_consents force row level security/);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(code).toMatch(new RegExp(`revoke all on table public\\.studio_sms_sender_owner_consents from ${role};`));
      expect(code).toMatch(new RegExp(`revoke execute on function public\\.record_studio_sms_sender_owner_consent\\([^)]*\\) from ${role};`));
    }
    expect(code.match(/grant [^;]*;/g)).toEqual([
      expect.stringMatching(/^grant select on table public\.studio_sms_identities to service_role;$/),
      expect.stringMatching(/^grant execute on function public\.record_studio_sms_sender_owner_consent\([^)]*\) to service_role;$/),
      expect.stringMatching(/^grant execute on function public\.start_studio_sms_test_verification\([^)]*\) to service_role;$/),
      expect.stringMatching(/^grant execute on function public\.pending_studio_sms_test_verification\([^)]*\) to service_role;$/),
      expect.stringMatching(/^grant execute on function public\.approve_studio_sms_test_verification\([^)]*\) to service_role;$/),
      expect.stringMatching(/^grant execute on function public\.consume_studio_sms_test_verification\([^)]*\) to service_role;$/),
    ]);
    expect(code).toMatch(/security definer/);
    expect(code).toMatch(/before update or delete on public\.studio_sms_sender_owner_consents/);
    expect(code).toMatch(/before truncate on public\.studio_sms_sender_owner_consents/);
    expect(code).toMatch(/p\.role\s*=\s*'owner'/);
    expect(code).toMatch(/p\.active\s*=\s*true/);
    const table = code.slice(code.indexOf("create table public.studio_sms_sender_owner_consents"), code.indexOf(");", code.indexOf("create table public.studio_sms_sender_owner_consents")));
    expect(table).not.toMatch(/phone|e164|destination/i);
    for (const col of ["studio_id", "owner_user_id", "consented_at", "consent_version", "text_test_text", "text_clients_opt_in", "accepted_test_text", "accepted_clients_opt_in", "action", "sms_display_name", "help_contact"]) {
      expect(table).toContain(col);
    }
  });

  it("0425: the confirmed texting name and HELP contact live in their own table, written only by the consent writer, read only by service_role", () => {
    const start = code.indexOf("create table public.studio_sms_identities");
    expect(start).toBeGreaterThan(-1);
    const table = code.slice(start, code.indexOf(");", start));
    for (const col of ["studio_id", "sms_display_name", "sms_help_contact", "sms_help_contact_confirmed_at", "sms_help_contact_confirmed_by", "consent_id"]) {
      expect(table).toContain(col);
    }
    expect(code).toMatch(/alter table public\.studio_sms_identities enable row level security/);
    expect(code).toMatch(/alter table public\.studio_sms_identities force row level security/);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(code).toMatch(new RegExp(`revoke all on table public\\.studio_sms_identities from ${role};`));
    }
    // The only writes to it are inside the consent writer, in the same transaction as the consent row.
    const writes = [...code.matchAll(/(insert into|update|delete from)\s+public\.studio_sms_identities\b/g)].map((m) => m.index!);
    const writer = code.indexOf("create or replace function public.record_studio_sms_sender_owner_consent(");
    const writerEnd = code.indexOf("$$;", writer);
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) expect(w > writer && w < writerEnd).toBe(true);
    // Never defaulted from another studio field.
    expect(code).not.toMatch(/postcare_contact_email|owner_email/);
  });

  it("0425: the test-number verifications hold only the number's HMAC and the RESULT, no code, live ten minutes, are purged within the hour, and are service_role only", () => {
    const start = code.indexOf("create table public.studio_sms_sender_test_verifications");
    const table = code.slice(start, code.indexOf(");", start));
    expect(table).toMatch(/phone_hash\s+text not null check \(phone_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
    // Twilio Verify owns the code, its expiry and its retries: no code and no attempt count here.
    expect(table).not.toMatch(/code|attempt/);
    for (const m of table.matchAll(/^\s+([a-z_]+)\s+/gm)) if (/phone|e164|destination/.test(m[1])) expect(m[1]).toMatch(/_hash$/);
    expect(table).toMatch(/expires_at <= created_at \+ interval '10 minutes'/);
    expect(code).toMatch(/alter table public\.studio_sms_sender_test_verifications enable row level security/);
    expect(code).toMatch(/alter table public\.studio_sms_sender_test_verifications force row level security/);
    expect(code).toMatch(/delete from public\.studio_sms_sender_test_verifications v\s+where v\.created_at <= pg_catalog\.clock_timestamp\(\) - interval '1 hour'/);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(code).toMatch(new RegExp(`revoke all on table public\\.studio_sms_sender_test_verifications from ${role};`));
      for (const fn of ["start", "pending", "approve", "consume"]) {
        expect(code).toMatch(new RegExp(`revoke execute on function public\\.${fn}_studio_sms_test_verification\\([^)]*\\) from ${role};`));
      }
    }
  });
});
