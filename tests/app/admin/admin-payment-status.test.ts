import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { redactAccountId } from "@/lib/payments/admin-payment-status";
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const HELPER = read("lib/payments/admin-payment-status.ts");
const HELPER_CODE = HELPER.replace(/^\s*\/\/.*$/gm, "");
const BADGE = read("app/admin/mode-badge.tsx");
describe("stale hardcoded admin claims are gone", () => {
  it("no admin surface hardcodes payments-off claims", () => {
    expect(read("app/admin/page.tsx")).not.toMatch(/Live payments are disabled/);
    expect(read("app/admin/studios/[id]/page.tsx")).not.toMatch(/Live payments disabled/);
    expect(read("app/admin/studios/new/page.tsx")).not.toMatch(/Live payments remain disabled/);
  });
});
describe("redaction-first helper", () => {
  it("redactAccountId never returns a full id", () => {
    expect(redactAccountId("acct_1Tp4X9AbCdEf5678")).toBe("acct_…5678");
    expect(redactAccountId(null)).toBeNull();
  });
  it("selects capability/status/count columns only — no sensitive identifiers", () => {
    expect(HELPER).toMatch(/stripe_livemode, stripe_account_id, stripe_account_status, stripe_charges_enabled, stripe_payouts_enabled/);
    expect(HELPER).toMatch(/select\("stripe_livemode"\)/);
    expect(HELPER).toMatch(/select\("stripe_livemode, status"\)/);
    expect(HELPER_CODE).not.toMatch(/payment_intent|stripe_customer|stripe_payment_method|fingerprint|last4|brand|email|client_id|intake|token/i);
    expect(HELPER).toMatch(/accountIdRedacted: redactAccountId\(/);
    expect(HELPER).not.toMatch(/accountId: row/);
  });
  it("creates NO client of its own and performs NO writes", () => {
    expect(HELPER).not.toMatch(/createAdminClient|createClient\(/);
    expect(HELPER).not.toMatch(/\.insert\(|\.update\(|\.delete\(|\.rpc\(/);
    expect(HELPER).toMatch(/import "server-only"/);
  });
  it("counts are mode-separated (per-row stripe_livemode), capability via the shared presenter", () => {
    expect(HELPER).toMatch(/\.eq\("stripe_livemode", livemode\)/);
    expect(HELPER).toMatch(/r\.stripe_livemode === livemode/);
    expect(HELPER).toMatch(/c\.stripe_livemode === livemode/);
    expect(HELPER).toMatch(/a\.stripe_livemode === livemode/);
    expect(HELPER).toMatch(/deriveConnectCapability\(/);
    expect(HELPER).toMatch(/loadError: true/);
  });
});
describe("shared admin mode badge", () => {
  it("badges from the ROW's stripe_livemode via the presenter; null renders unknown, never test", () => {
    expect(BADGE).toMatch(/modeBadgeForRow/);
    expect(BADGE).toMatch(/"unknown mode"/);
    expect(BADGE).toMatch(/livemode: boolean \| null \| undefined/);
  });
  it("manual-review queue uses the shared badge (local duplicate removed)", () => {
    const mr = read("app/admin/payments/manual-review/page.tsx");
    expect(mr).toMatch(/AdminModeBadge/);
    expect(mr).not.toMatch(/function ModeBadge\(/);
  });
});
describe("admin pages render status, not a Stripe data dump", () => {
  it("studio detail shows both mode rows + redacted account + mode-separated counts", () => {
    const page = read("app/admin/studios/[id]/page.tsx");
    expect(page).toMatch(/PaymentModeCard label="Live"/);
    expect(page).toMatch(/PaymentModeCard label="Test"/);
    expect(page).toMatch(/row\.accountIdRedacted/);
    expect(page).toMatch(/row\.attempts\.succeeded/);
    expect(page).toMatch(/No \{label\.toLowerCase\(\)\}-mode row/);
  });
  it("the banner on Operations is counts-only (no per-studio identifiers)", () => {
    const page = read("app/admin/system-cards.tsx");
    expect(page).toMatch(/summary\.ready/);
    expect(page).toMatch(/summary\.payoutsPending/);
    expect(page).not.toMatch(/acct_|stripe_account_id/);
  });
});
