import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
const ROOT = "app/(app)";
const LEDGER_WRITERS = /(\.rpc\(|\brpcAcrossStackSignatures\(\s*\w+\s*,)\s*["'](record_sms_consent|record_sms_keyword|record_signed_sms_keyword|record_sms_provider_stop)["']/;
const RENEWAL_WRITER = /(\.rpc\(|\brpcAcrossStackSignatures\(\s*\w+\s*,)\s*["']renew_appointment_sms_consent["']/;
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
  it("only a signed personal response or a portal action can reach the appointment renewal writer", () => {
    const tree = [...files("app"), ...files("lib")].map((path) => ({ path, text: readFileSync(path, "utf8") }));
    const callers = (expression: RegExp) => tree.filter((s) => expression.test(s.text)).map((s) => s.path).sort();
    expect(RENEWAL_WRITER.test('admin.rpc("renew_appointment_sms_consent", {})')).toBe(true);
    expect(callers(RENEWAL_WRITER)).toEqual(["lib/sms/personal-renewal.ts"]);
    expect(callers(/\bconfirmPersonalRenewal\b/)).toEqual([
      "app/portal/sms-renewal-actions.ts", "lib/sms/consent-request.ts", "lib/sms/personal-renewal.ts",
    ]);
    expect(callers(/\bconfirmSmsConsentRequest\b/)).toEqual(["app/text-consent/[token]/actions.ts", "lib/sms/consent-request.ts"]);
    expect(callers(/\bissueSmsConsentRequest\b/)).toEqual(["app/(app)/clients/[id]/sms-consent-request-actions.ts", "lib/sms/consent-request.ts"]);
    expect(sources.filter((s) => RENEWAL_WRITER.test(s.text))).toEqual([]);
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
    expect(LEDGER_WRITERS.test('rpcAcrossStackSignatures(admin, "record_signed_sms_keyword", [args])')).toBe(true);
    expect(LEDGER_WRITERS.test(`admin.rpc('record_sms_keyword', {})`)).toBe(true);
    expect(EVIDENCE_WRITE.test(`admin.from("clients").update({ sms_opted_out_at: null })`)).toBe(true);
    expect(EVIDENCE_WRITE.test(`admin.from("clients").insert({ name, sms_consent_at: now })`)).toBe(true);
    expect(EVIDENCE_WRITE.test(`admin.from("clients").update({ name })`)).toBe(false);
  });
  it("the existing ledger writers are called only from the booking actions and signed inbound webhook", () => {
    const callers = [...files("app"), ...files("lib")]
      .filter((path) => LEDGER_WRITERS.test(readFileSync(path, "utf8")))
      .sort();
    expect(callers).toEqual(["lib/sms/consent-ledger-store.ts"]);
    const signed = [...files("app"), ...files("lib")]
      .filter((path) => /\brecordSignedSmsKeyword\b/.test(readFileSync(path, "utf8"))).sort();
    expect(signed).toEqual(["app/api/twilio/inbound-sms/route.ts", "lib/sms/consent-ledger-store.ts"]);
    const storeUsers = [...files("app"), ...files("lib")]
      .filter((path) => /from "@\/lib\/sms\/consent-ledger-store"/.test(readFileSync(path, "utf8")))
      .filter((path) => /\b(recordSmsConsent|recordSmsKeyword)\b/.test(readFileSync(path, "utf8")))
      .sort();
    expect(storeUsers).toEqual([
      "app/api/twilio/inbound-sms/route.ts",
      "app/book/[slug]/actions.ts",
      "app/portal/rebook-actions.ts",
    ]);
  });
});
describe("the owner number-setup consent has one writer of its own", () => {
  const OWNER_WRITER = /\.rpc\(\s*["']record_studio_sms_sender_owner_consent["']/;
  const DIRECT_TABLE = /\.from\(\s*["']studio_sms_sender_owner_consents["']/;
  const tree = [...files("app"), ...files("lib")].map((path) => ({ path, text: readFileSync(path, "utf8") }));
  const SQL = readFileSync("supabase/migrations/0429_studio_sms_sender_owner_consents.sql", "utf8");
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
  it("only the owner's server writer can pair a personal agreement and a sender claim", () => {
    expect(tree.filter((s) => /\.rpc\(\s*["']claim_confirmed_studio_sms_sender["']/.test(s.text)).map((s) => s.path))
      .toEqual(["lib/sms/owner-consent.ts"]);
    expect(tree.filter((s) => /\.rpc\(\s*["']claim_studio_sms_provisioning["']/.test(s.text))).toEqual([]);
    const action = readFileSync("app/(app)/settings/integrations/text-messaging/actions.ts", "utf8");
    expect(action).toContain(".forClaim(");
    expect(action).not.toContain("consents: createOwnerConsentRecorder(");
  });
  it("the owner writer never reaches the client ledger, and the client ledger writers never reach the owner table", () => {
    const owner = readFileSync("lib/sms/owner-consent.ts", "utf8");
    expect(owner).not.toMatch(LEDGER_WRITERS);
    expect(owner).not.toMatch(/sms_consent_events|sms_keyword_events/);
    expect(code).not.toMatch(/sms_consent_events|sms_keyword_events|record_sms_consent|record_sms_keyword/);
  });
  it("0429: its own table, RLS on, every privilege revoked, append-only, one definer writer for service_role only, owner check inside, no phone", () => {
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
      expect.stringMatching(/^grant execute on function public\.purge_expired_studio_sms_test_verifications\(\) to service_role;$/),
      expect.stringMatching(/^grant execute on function public\.sms_help_studio_for_number\(text\) to service_role;$/),
      expect.stringMatching(/^grant execute on function public\.studio_sms_campaign_sweep_batch\(integer\) to service_role;$/),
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
  it("0429 says what it stores: the owner's test number is never stored, and the HELP contact may be a phone number shown to clients", () => {
    expect(SQL).toContain("the owner's test number is never stored");
    expect(SQL).not.toContain("No phone number of any kind is stored");
  });
  it("0429: expired test verifications are purged on a clock too, by a service_role-only command the daily cron calls", () => {
    const start = code.indexOf("create or replace function public.purge_expired_studio_sms_test_verifications()");
    expect(start).toBeGreaterThan(-1);
    const body = code.slice(start, code.indexOf("$$;", code.indexOf("as $$", start)));
    expect(body).toMatch(/returns integer/);
    expect(body).toMatch(/security definer/);
    expect(body).toMatch(/delete from public\.studio_sms_sender_test_verifications v\s+where v\.created_at <= pg_catalog\.clock_timestamp\(\) - interval '1 hour'/);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(code).toMatch(new RegExp(`revoke execute on function public\\.purge_expired_studio_sms_test_verifications\\(\\) from ${role};`));
    }
    const route = readFileSync("app/api/cron/sms-test-verification-purge/route.ts", "utf8");
    expect(route).toContain('rpcAcrossStackSignatures(createAdminClient(), "purge_expired_studio_sms_test_verifications", [undefined])');
    const crons = (JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] }).crons;
    expect(crons.find((c) => c.path === "/api/cron/sms-test-verification-purge")?.schedule).toMatch(/^\d+ \d+ \* \* \*$/);
  });
  it("0429 redefines 0426's HELP lookup: same signature and columns, the confirmed name, ONLY a confirmed contact, never another studio field", () => {
    const start = code.indexOf("create or replace function public.sms_help_studio_for_number(");
    expect(start).toBeGreaterThan(-1);
    const body = code.slice(start, code.indexOf("$$;", code.indexOf("as $$", start)));
    expect(body).toMatch(/p_phone_number text\s*\)\s*returns table \(studio_name text, display_name text, help_contact text\)/);
    expect(body).toMatch(/security definer/);
    expect(body).toMatch(/set search_path = pg_catalog, pg_temp/);
    expect(body).toMatch(/s\.status = 'active'/);
    expect(body).toMatch(/having pg_catalog\.count\(\*\) = 1/);
    expect(body).not.toMatch(/resolve_approved_studio_sms_sender|studio_sms_pause/);
    expect(body).toMatch(/left join public\.studio_sms_identities i on i\.studio_id = st\.id/);
    expect(body).toMatch(/i\.sms_display_name as display_name/);
    expect(body).toMatch(/case when i\.sms_help_contact_confirmed_at is not null then i\.sms_help_contact end as help_contact/);
    expect(body).not.toMatch(/postcare_contact_email|owner_email|auth\.users|null::text as help_contact/);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(code).toMatch(new RegExp(`revoke execute on function public\\.sms_help_studio_for_number\\(text\\) from ${role};`));
    }
    expect(start).toBeGreaterThan(code.indexOf("create table public.studio_sms_identities"));
  });
  it("0429: the campaign sweep takes studios through one narrow definer that stamps an attempt on each, oldest attempt first", () => {
    const t = code.indexOf("create table public.studio_sms_campaign_sweep_attempts");
    expect(t).toBeGreaterThan(-1);
    const table = code.slice(t, code.indexOf(");", t));
    expect(table).toMatch(/studio_id\s+uuid\s+primary key references public\.studios \(id\) on delete cascade/);
    expect(table).toMatch(/attempted_at\s+timestamptz\s+not null/);
    expect(code).toMatch(/alter table public\.studio_sms_campaign_sweep_attempts enable row level security/);
    expect(code).toMatch(/alter table public\.studio_sms_campaign_sweep_attempts force row level security/);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(code).toMatch(new RegExp(`revoke all on table public\\.studio_sms_campaign_sweep_attempts from ${role};`));
    }
    expect(code).not.toMatch(/alter table public\.studio_sms_sender_campaign_bindings/);
    const start = code.indexOf("create or replace function public.studio_sms_campaign_sweep_batch(");
    expect(start).toBeGreaterThan(t);
    const body = code.slice(start, code.indexOf("$$;", code.indexOf("as $$", start)));
    expect(body).toMatch(/returns table \(studio_id uuid\)/);
    expect(body).toMatch(/security definer/);
    expect(body).toMatch(/set search_path = pg_catalog, pg_temp/);
    expect(body).toMatch(/s\.status = 'active'/);
    expect(body).toMatch(/order by a\.attempted_at asc nulls first, s\.studio_id asc/);
    expect(body).toMatch(/limit least\(greatest\(coalesce\(p_limit, 0\), 0\), 500\)/);
    expect(body).toMatch(/insert into public\.studio_sms_campaign_sweep_attempts/);
    expect(body).toMatch(/on conflict \(studio_id\) do update set attempted_at = excluded\.attempted_at/);
    const select = body.slice(body.indexOf("as $$"));
    expect(select).not.toMatch(/phone_number|messaging_service_sid|phone_number_sid|campaign_bindings|campaign_status/);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(code).toMatch(new RegExp(`revoke execute on function public\\.studio_sms_campaign_sweep_batch\\(integer\\) from ${role};`));
    }
    const down = readFileSync("supabase/rollbacks/0429_studio_sms_sender_owner_consents.down.sql", "utf8");
    expect(down.indexOf("drop function if exists public.studio_sms_campaign_sweep_batch(integer);")).toBeGreaterThan(-1);
    expect(down.indexOf("drop function if exists public.studio_sms_campaign_sweep_batch(integer);")).toBeLessThan(
      down.indexOf("drop table if exists public.studio_sms_campaign_sweep_attempts;"),
    );
    const sweep = readFileSync("lib/sms/campaign-binding-sync.ts", "utf8");
    expect(sweep).toContain('args.admin.rpc("studio_sms_campaign_sweep_batch", { p_limit: 1 })');
    expect(sweep).not.toMatch(/\.from\(\s*["']studio_sms_senders["']/);
  });
  it("0429 DOWN restores 0426's HELP lookup body before dropping the identities table, so HELP keeps answering", () => {
    const down = readFileSync("supabase/rollbacks/0429_studio_sms_sender_owner_consents.down.sql", "utf8").split("\n").filter((l) => !/^\s*--/.test(l)).join("\n");
    const v0426 = readFileSync("supabase/migrations/0426_sms_consent_renewal.sql", "utf8");
    const fnOf = (sql: string) => {
      const i = sql.indexOf("create or replace function public.sms_help_studio_for_number(");
      return sql.slice(i, sql.indexOf("$$;", sql.indexOf("as $$", i)) + 3).replace(/\s+/g, " ");
    };
    expect(fnOf(down)).toBe(fnOf(v0426));
    expect(down.indexOf("create or replace function public.sms_help_studio_for_number(")).toBeLessThan(down.indexOf("drop table if exists public.studio_sms_identities"));
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(down).toMatch(new RegExp(`revoke execute on function public\\.sms_help_studio_for_number\\(text\\) from ${role};`));
    }
    expect(down).toMatch(/grant execute on function public\.sms_help_studio_for_number\(text\) to service_role;/);
  });
  it("0429: the confirmed texting name and HELP contact live in their own table, written only by the consent writer, read only by service_role", () => {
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
    const writes = [...code.matchAll(/(insert into|update|delete from)\s+public\.studio_sms_identities\b/g)].map((m) => m.index!);
    const writer = code.indexOf("create or replace function public.record_studio_sms_sender_owner_consent(");
    const writerEnd = code.indexOf("$$;", writer);
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) expect(w > writer && w < writerEnd).toBe(true);
    expect(code).not.toMatch(/postcare_contact_email|owner_email/);
  });
  it("0429 start reads the clock ONCE for created_at and expires_at, so the ten-minute check can never fail by a microsecond", () => {
    const start = code.indexOf("create or replace function public.start_studio_sms_test_verification(");
    const body = code.slice(start, code.indexOf("$$;", code.indexOf("as $$", start)));
    expect(body).toMatch(/v_now\s+timestamptz;/);
    expect(body).toMatch(/v_now := pg_catalog\.clock_timestamp\(\);\s*insert into public\.studio_sms_sender_test_verifications/);
    expect(body).toMatch(/values \(p_studio_id, p_owner_user_id, p_phone_hash, p_hash_key_id,\s*v_now, v_now \+ interval '10 minutes'\)/);
    const insert = body.slice(body.indexOf("insert into public.studio_sms_sender_test_verifications"));
    expect(insert.slice(0, insert.indexOf(";"))).not.toMatch(/clock_timestamp/);
  });
  it("0429: the test-number verifications hold only the number's HMAC and the RESULT, no code, live ten minutes, are purged within the hour, and are service_role only", () => {
    const start = code.indexOf("create table public.studio_sms_sender_test_verifications");
    const table = code.slice(start, code.indexOf(");", start));
    expect(table).toMatch(/phone_hash\s+text not null check \(phone_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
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
