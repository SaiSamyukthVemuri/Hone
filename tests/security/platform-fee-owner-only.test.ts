import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// HON-90: Hone's fee is between Hone and the studio owner. It never reaches a client's price, portal, booking page, receipt or message, nor the dashboard.
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
const FEE = /platform[-_]?fee|application_fee/i;

describe("who can meet the platform fee", () => {
  it("only these files know it (a new one is a review decision)", () => {
    const files = ["app", "lib", "components"].flatMap(walk).filter((f) => FEE.test(readFileSync(f, "utf8"))).sort();
    expect(files).toEqual([
      "app/(app)/financials/statement/statement-view.tsx",
      "app/(app)/settings/payments/PaymentsView.tsx",
      "app/(app)/settings/payments/PlatformFeeCard.tsx",
      "app/(app)/settings/payments/actions.ts",
      "app/(app)/settings/payments/platform-fee-actions.ts",
      "app/(app)/settings/payments/refresh/page.tsx",
      "app/admin/revenue/exempt-studios.tsx",
      "app/admin/revenue/page.tsx",
      "app/admin/studios/[id]/agreement-actions.ts",
      "app/admin/studios/[id]/offer/page.tsx",
      "app/admin/studios/[id]/page.tsx",
      "app/admin/studios/[id]/platform-fee-exemption-actions.ts",
      "app/admin/studios/[id]/platform-fee-exemption-control.tsx",
      "app/admin/studios/[id]/platform-fee-section.tsx",
      "app/api/cron/stuck-fee-sweep/route.ts",
      "app/api/stripe/webhook/route.ts",
      "components/practice-finance/stripe-fees-card.tsx",
      "lib/admin/audit-list.ts",
      "lib/admin/business/book-reads.ts",
      "lib/admin/business/card-volume.ts",
      "lib/admin/business/definitions.ts",
      "lib/admin/business/sample.ts",
      "lib/admin/business/studio-revenue.ts",
      "lib/admin/business/transactions.ts",
      "lib/admin/issues.ts",
      "lib/admin/platform-fee.ts",
      "lib/billing/deposit.ts",
      "lib/billing/payment-partial-refund.ts",
      "lib/billing/payment-refund.ts",
      "lib/billing/payment-webhook-reconciliation.ts",
      "lib/billing/platform-fee-acceptance.ts",
      "lib/billing/platform-fee-copy.ts",
      "lib/billing/platform-fee-returns.ts",
      "lib/billing/platform-fee-settlement.ts",
      "lib/billing/platform-fee.ts",
      "lib/billing/session-payment-charge.ts",
      "lib/billing/visit-payments-core.ts",
      "lib/billing/visit-payments.ts",
      "lib/dashboard/other-money-forms.ts",
      "lib/export/resource-registry.ts",
      "lib/finance/quickbooks-export.ts",
      "lib/finance/quickbooks-read.ts",
      "lib/finance/statement-copy.ts",
      "lib/finance/statement-money-read.ts",
      "lib/finance/statement-read.ts",
      "lib/finance/statement.ts",
      "lib/practice-finance/accountant-export.ts",
      "lib/practice-finance/categories.ts",
      "lib/practice-finance/owner-fee-check.ts",
      "lib/practice-finance/stripe-fees.ts",
      "lib/practice-finance/stripe-records.ts",
      "lib/stripe/e2e-fake-deposits.ts",
      "lib/stripe/e2e-fake-stripe.ts",
    ]);
  });

  it("only the owner's statement and its exports ask for it; a client's statement does not", () => {
    const asking = walk("lib").filter((f) => /platformFees: true/.test(readFileSync(f, "utf8"))).sort();
    expect(asking).toEqual(["lib/finance/quickbooks-read.ts", "lib/finance/statement-read.ts"]);
    for (const f of asking) expect(readFileSync(f, "utf8"), f).toMatch(/role !== "owner"/);
  });

  it("Hone's own subscription billing knows no platform fee", () => {
    for (const f of walk("lib/subscriptions")) expect(FEE.test(readFileSync(f, "utf8")), f).toBe(false);
  });
});
