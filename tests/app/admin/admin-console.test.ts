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

const PAGE = read("app/admin/page.tsx");
const PAGE_CODE = codeOnly(PAGE);
const LAYOUT = read("app/admin/layout.tsx");

describe("operator-only access (reuses the /admin layout isAdmin gate)", () => {
  it("the admin layout still guards every /admin route", () => {
    expect(LAYOUT).toMatch(/if \(!user\) redirect\("\/login"\);/);
    expect(LAYOUT).toMatch(/if \(!isAdmin\(user\.email\)\) redirect\("\/dashboard"\);/);
  });

  it("the console reads via the service-role admin client (gated by the layout)", () => {
    expect(PAGE).toMatch(/from "@\/lib\/supabase\/admin-server"/);
    expect(PAGE_CODE).toMatch(/createAdminClient\(\)/);
  });

  it("exposes the New Studio Wizard from the admin nav", () => {
    expect(LAYOUT).toMatch(/href="\/admin\/studios\/new"/);
    expect(LAYOUT).toMatch(/New studio/);
  });
});

describe("Admin Console V1 surface", () => {
  it("renders the console header and a STATE-DRIVEN payment banner (PR B)", () => {
    expect(PAGE).toMatch(/Internal operator tools for invite-only studio setup\./);
    expect(PAGE).not.toMatch(/Live payments are disabled\./);
    expect(PAGE).toMatch(/Stripe runtime:/);
    expect(PAGE).toMatch(/LIVE mode: real charges possible/);
    expect(PAGE).toMatch(/test mode: no real charges/);
    expect(PAGE).toMatch(/payouts pending/);
    expect(PAGE).toMatch(/not\s*\n?\s*connected/);
    expect(PAGE).toMatch(/summary could not be loaded/);
    expect(PAGE).toMatch(/loadPlatformPaymentSummary/);
  });

  it("has a Studio setup card linking to the New Studio Wizard", () => {
    expect(PAGE).toMatch(/Studio setup/);
    expect(PAGE).toMatch(/Create new studio/);
    expect(PAGE).toMatch(/href="\/admin\/studios\/new"/);
  });

  it("shows the overview counts (cheap, from existing tables)", () => {
    expect(PAGE).toMatch(/Pending owner invites/);
    expect(PAGE).toMatch(/Accepted owner invites/);
    expect(PAGE).toMatch(/Studios needing owner/);
    expect(PAGE_CODE).toMatch(/\.eq\("role", "owner"\)/);
    expect(PAGE_CODE).toMatch(/practitioners\(count\)/);
    expect(PAGE_CODE).toMatch(/services\(count\)/);
    expect(PAGE_CODE).toMatch(/studio_availability_default\(count\)/);
  });

  it("renders the studios table with slug, timezone, invite status, and setup flags", () => {
    expect(PAGE).toMatch(/Owner invite/);
    expect(PAGE).toMatch(/Timezone/);
    expect(PAGE).toMatch(/\/book\/\$\{s\.slug\}/);
    expect(PAGE).toMatch(/label="Owner"/);
    expect(PAGE).toMatch(/label="Services"/);
    expect(PAGE).toMatch(/label="Availability"/);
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
});
