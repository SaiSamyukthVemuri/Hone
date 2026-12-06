import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}

const BOTH_MODE_READERS = ["lib/payments/admin-payment-status.ts", "lib/stripe/studio-platform.ts", "lib/billing/studio-live.ts"];

const TABLE_READERS = [
  "app/portal/payment-method-actions.ts",
  "app/(app)/settings/payments/actions.ts",
  "app/(app)/settings/payments/return/page.tsx",
  "app/api/stripe/webhook/route.ts",
  "lib/billing/session-payment-charge.ts",
  "lib/billing/session-payment-eligibility.ts",
  "lib/stripe/account.ts",
];

describe("every studio_payment_settings read is mode-scoped", () => {
  for (const file of TABLE_READERS) {
    it(`${file}: each .from("studio_payment_settings") block filters by stripe_livemode`, () => {
      const src = read(file);
      const blocks = src.split('.from("studio_payment_settings")').slice(1);
      expect(blocks.length).toBeGreaterThan(0);
      for (const block of blocks) {
        const chain = block.slice(0, block.indexOf("maybeSingle") + 1 || 400);
        expect(chain).toMatch(/\.eq\("stripe_livemode",\s*(inferStripeLivemode\(\)|livemode|ctx\.livemode)\)/);
      }
    });
  }

  it("no reader uses a hardcoded livemode literal (env-gated model preserved)", () => {
    for (const file of TABLE_READERS) {
      const src = read(file);
      expect(src).not.toMatch(/\.eq\("stripe_livemode",\s*(false|true)\)/);
    }
  });

  it("repo-wide: no UNSCOPED .from(\"studio_payment_settings\") exists outside the known readers", () => {
    const { execSync } = require("node:child_process") as typeof import("node:child_process");
    const out = execSync(
      `grep -rl '\\.from("studio_payment_settings")' app lib components --include='*.ts' --include='*.tsx' || true`,
      { cwd: path.resolve(__dirname, "../../../"), encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean)
      .sort();
    expect(out).toEqual([...TABLE_READERS, ...BOTH_MODE_READERS].sort());
  });
});

describe("get_studio_payment_settings_display callers pass the deployment mode", () => {
  it("Settings → Payments page passes p_stripe_livemode: inferStripeLivemode()", () => {
    const src = read("app/(app)/settings/payments/PaymentsView.tsx");
    expect(src).toMatch(
      /get_studio_payment_settings_display",\s*\n?\s*\{ p_studio_id: studio\.id, p_stripe_livemode: inferStripeLivemode\(\) \}/,
    );
  });

  it("dashboard payment status passes p_stripe_livemode: inferStripeLivemode()", () => {
    const src = read("app/(app)/dashboard/page.tsx");
    expect(src).toMatch(
      /get_studio_payment_settings_display",\s*\n?\s*\{ p_studio_id: studioId, p_stripe_livemode: inferStripeLivemode\(\) \}/,
    );
  });
});

describe("live runtime can never touch the other mode's account id", () => {
  it("refresh + dashboard-login actions load the account id mode-scoped", () => {
    const src = read("app/(app)/settings/payments/actions.ts");
    expect(src).toMatch(/stripeAccountId: settings\.stripe_account_id/);
    expect(src).toMatch(/createExpressDashboardLoginLink\(studio\.id, settings\.stripe_account_id\)/);
  });

  it("the onboarding return page syncs the current-mode account only", () => {
    const src = read("app/(app)/settings/payments/return/page.tsx");
    expect(src).toMatch(/\.eq\("stripe_livemode", inferStripeLivemode\(\)\)/);
    expect(src).toMatch(/stripeAccountId: settings\.stripe_account_id/);
  });

  it("createOrLoadConnectedAccountForStudio remains mode-parameterized (RPC claim carries livemode)", () => {
    const src = read("lib/stripe/account.ts");
    expect(src).toMatch(/create_or_claim_stripe_account_provisioning/);
    expect(src).toMatch(/p_stripe_livemode:\s*livemode/);
  });
});
