import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8");
}
function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const OPERATIONS = read("app/admin/ops-alerts/page.tsx") + read("app/admin/system-cards.tsx");
const DIRECTORY = read("app/admin/studios/page.tsx");
const RECORDS = codeOnly(read("lib/admin/studios.ts"));
const COUNTS = codeOnly(read("lib/admin/attention-reads.ts"));
const PAGE_CODE = [read("app/admin/page.tsx"), DIRECTORY, read("app/admin/leads/page.tsx")].map(codeOnly).join("\n") + RECORDS;
const LAYOUT = read("app/admin/layout.tsx");
describe("operator-only access (reuses the /admin layout isAdmin gate)", () => {
  it("the admin layout still guards every /admin route", () => {
    expect(LAYOUT).toMatch(/if \(!user\) redirect\("\/login"\);/);
    expect(LAYOUT).toMatch(/if \(!isAdmin\(user\)\) redirect\("\/dashboard"\);/);
  });
  it("the console reads via the service-role admin client, after the operator check", () => {
    for (const code of [RECORDS, COUNTS]) expect(code).toMatch(/await requirePlatformAdmin\(\);\s*const admin = createAdminClient\(\);/);
  });
  it("exposes the New Studio Wizard from the admin nav", () => {
    expect(LAYOUT).toMatch(/href="\/admin\/studios\/new"/);
    expect(LAYOUT).toMatch(/New studio/);
  });
});
describe("Admin Console surface", () => {
  it("Operations has the STATE-DRIVEN payment banner (PR B)", () => {
    expect(OPERATIONS).not.toMatch(/Live payments are disabled\./);
    expect(OPERATIONS).toMatch(/Stripe runtime:/);
    expect(OPERATIONS).toMatch(/LIVE mode: real charges possible/);
    expect(OPERATIONS).toMatch(/test mode: no real charges/);
    expect(OPERATIONS).toMatch(/payouts pending/);
    expect(OPERATIONS).toMatch(/not\s*\n?\s*connected/);
    expect(OPERATIONS).toMatch(/summary could not be loaded/);
    expect(OPERATIONS).toMatch(/loadPlatformPaymentSummary/);
  });
  it("the studio facts are counts and staff names, from existing tables", () => {
    expect(RECORDS).toMatch(/\.eq\("role", "owner"\)/);
    expect(RECORDS).toMatch(/services\(count\)/);
    expect(RECORDS).toMatch(/studio_availability_default\(count\)/);
  });
});
describe("data privacy: NO client-level clinical data in the console", () => {
  it("reads only aggregate counts + operational metadata (no client/clinical row reads)", () => {
    expect(PAGE_CODE).not.toMatch(/\.from\("clients"\)\s*\n?\s*\.select/);
    expect(PAGE_CODE).not.toMatch(
      /\.from\("(sessions|session_blocks|treatment_areas|intake_submissions)"\)/,
    );
    expect(PAGE_CODE).not.toMatch(
      /\.from\("(record_keeping_exposure_incidents|imported_treatment_memories|import_batches)"\)/,
    );
    expect(PAGE_CODE).not.toMatch(
      /\.from\("(appointment_payments|payment_charge_attempts|manual_fee_charge_attempts|stripe_events|studio_payment_settings)"\)/,
    );
  });
  it("selects no treatment / exposure / payment / token / audit content columns", () => {
    expect(PAGE_CODE).not.toMatch(
      /treatment_area_text|tolerance_text|reaction_text|caution_note|exposed_person|probe_lot/i,
    );
    expect(PAGE_CODE).not.toMatch(/stripe_|payment_intent|client_secret|livemode/i);
    expect(PAGE_CODE).not.toMatch(/\btoken\b|audit_event|\.from\("[^"]*audit/i);
  });
  it("the Overview only counts what waits: no payment, alert or lead row leaves the database", () => {
    for (const table of ["ops_alerts", "payment_charge_attempts", "demo_requests", "platform_lead_alerts"]) {
      expect(COUNTS).toMatch(new RegExp(`from\\("${table}"\\)\\.select\\("id", \\{ count: "exact", head: true \\}\\)`));
    }
    expect(COUNTS).not.toMatch(/\.(insert|update|upsert|delete)\(/);
  });
});
