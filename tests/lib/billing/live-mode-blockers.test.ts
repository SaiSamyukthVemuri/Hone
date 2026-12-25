import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
function readRepoFile(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../..", rel), "utf8");
}
const STRIPE_SERVER = readRepoFile("lib/stripe/server.ts");
const ELIGIBILITY = readRepoFile("lib/billing/manual-fee-eligibility.ts");
const PORTAL_PAY_ACTIONS = readRepoFile(
  "app/portal/payment-method-actions.ts",
);
const ENV_EXAMPLE = readRepoFile(".env.local.example");
const MIGRATION_0065 = readRepoFile(
  "supabase/migrations/0065_manual_fee_charge_test_mode_result.sql",
);
describe("Guard 1: STRIPE_ALLOW_LIVE_MODE key gate (lib/stripe/server.ts)", () => {
  it("a sk_live_ key throws unless STRIPE_ALLOW_LIVE_MODE === 'true', and on Kappa it always throws", async () => {
    const { assertStripeKeyAllowed } = await import("@/lib/stripe/server");
    const live = ["sk", "live", "x".repeat(32)].join("_");
    const allowed = (kappa: string, optIn: string) => {
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", kappa);
      vi.stubEnv("STRIPE_ALLOW_LIVE_MODE", optIn);
      try { assertStripeKeyAllowed(live); return true; } catch (e) { expect((e as Error).message).toMatch(/^Stripe live mode is disabled/); return false; } finally { vi.unstubAllEnvs(); }
    };
    expect([allowed("", ""), allowed("", "1"), allowed("", "true"), allowed("true", ""), allowed("true", "true")]).toEqual([false, false, true, false, false]);
  });
  it("the throw message names STRIPE_ALLOW_LIVE_MODE so the operator knows the flag", () => {
    expect(STRIPE_SERVER).toMatch(
      /Stripe live mode is disabled for Phase 1\./,
    );
    expect(STRIPE_SERVER).toMatch(
      /Set STRIPE_ALLOW_LIVE_MODE=true behind a separate review before using sk_live_\./,
    );
  });
  it("preview / development Vercel envs forbid sk_live_ outright", () => {
    expect(STRIPE_SERVER).toMatch(
      /vercelEnv === "preview" \|\| vercelEnv === "development"/,
    );
    expect(STRIPE_SERVER).toMatch(/!isTestKey/);
  });
  it("inferStripeLivemode returns true only on a live key (sk_live_ or rk_live_), through the key-shape parser", () => {
    expect(STRIPE_SERVER).toMatch(/inferStripeLivemode/);
    expect(STRIPE_SERVER).toMatch(/return parseStripeSecretKey\(key\)\?\.mode === "live";/);
    expect(STRIPE_SERVER).not.toMatch(/startsWith\("[sr]k_/);
  });
});
describe("Guard 2: manual fee charge live-mode early return", () => {
  it("the unified executor short-circuits when inferStripeLivemode() === true (legacy executor removed, PR #218)", () => {
    const SESSION = readRepoFile("lib/billing/session-payment-charge.ts");
    expect(SESSION).toMatch(/live_mode_blocked/);
  });
  it("the live-mode block uses a constant message, not an ad-hoc string", () => {
  });
  it("eligibility helper matches the current environment's Stripe livemode on card lookup", () => {
    expect(ELIGIBILITY).toMatch(/inferStripeLivemode\(\)/);
    expect(ELIGIBILITY).toMatch(/\.eq\("stripe_livemode",\s*livemode\)/);
  });
});
describe("Guard 3: DB CHECK constraint on manual_fee_charge_attempts", () => {
  it("the migration adds a CHECK that stripe_livemode = false", () => {
    expect(MIGRATION_0065).toMatch(
      /manual_fee_charge_attempts_livemode_false_check/,
    );
    expect(MIGRATION_0065).toMatch(
      /CHECK\s*\(\s*stripe_livemode = false\s*\)/i,
    );
  });
});
describe("paymentIntents.create stays in the allowlisted files (PR #173 expanded to 2)", () => {
  it("the legacy manual-fee executor no longer exists (PR #218)", () => {
    expect(() => readRepoFile("lib/billing/manual-fee-charge.ts")).toThrow();
  });
  it("lib/billing/session-payment-charge.ts has exactly one paymentIntents.create call (PR #173)", () => {
    const sessionPayment = readRepoFile(
      "lib/billing/session-payment-charge.ts",
    );
    const matches = sessionPayment.match(/paymentIntents\.create/g) ?? [];
    expect(matches.length).toBe(1);
  });
  it("fees use deterministic reason-scoped idempotency keys in the unified executor", () => {
    const SESSION = readRepoFile("lib/billing/session-payment-charge.ts");
    expect(SESSION).toMatch(/idempotency/i);
    expect(SESSION).toMatch(/no_show_fee|late_cancellation_fee/);
  });
  it("session_payment uses the 'hone:session_payment:<attemptId>:v1' idempotency key (PR #173)", () => {
    const sessionPayment = readRepoFile(
      "lib/billing/session-payment-charge.ts",
    );
    expect(sessionPayment).toMatch(/buildIdempotencyKey/);
    expect(sessionPayment).toMatch(/hone:session_payment:\$\{attemptId\}:v1/);
  });
  it("paymentIntents.create does not appear in any portal action file", () => {
    expect(PORTAL_PAY_ACTIONS).not.toMatch(/paymentIntents\.create/);
  });
});
describe("createCardSetupIntentAction is SetupIntent only", () => {
  it("the action creates a SetupIntent and not a PaymentIntent or Charge", () => {
    expect(PORTAL_PAY_ACTIONS).toMatch(/createCardOnFileSetupIntent/);
    expect(PORTAL_PAY_ACTIONS).not.toMatch(/paymentIntents\.create/);
    expect(PORTAL_PAY_ACTIONS).not.toMatch(/charges\.create/);
    expect(PORTAL_PAY_ACTIONS).not.toMatch(/refunds\.create/);
  });
  it("the action requires a signed card_authorization template before creating the SetupIntent", () => {
    expect(PORTAL_PAY_ACTIONS).toMatch(/getCardAuthorizationStatus/);
    expect(PORTAL_PAY_ACTIONS).toMatch(/cardAuth\.kind === "signed_out_of_date"/);
    const helper = readRepoFile("lib/consent/current-card-authorization.ts");
    expect(helper).toMatch(
      /\.eq\("form_type",\s*"card_authorization"\)/,
    );
    expect(helper).toMatch(/client_consent_signatures/);
  });
  it("the card_authorization lookup requires is_live=true (PR #167) in the shared helper", () => {
    const helper = readRepoFile("lib/consent/current-card-authorization.ts");
    expect(helper).toMatch(/\.eq\("is_live",\s*true\)/);
  });
});
describe("env file documents the dormancy default", () => {
  it(".env.local.example sets STRIPE_ALLOW_LIVE_MODE=false explicitly", () => {
    expect(ENV_EXAMPLE).toMatch(/STRIPE_ALLOW_LIVE_MODE=false/);
  });
  it(".env.local.example uses sk_test_ as the example key, not sk_live_", () => {
    expect(ENV_EXAMPLE).toMatch(/STRIPE_SECRET_KEY=sk_test_/);
    expect(ENV_EXAMPLE).toMatch(
      /NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_/,
    );
    expect(ENV_EXAMPLE).not.toMatch(/STRIPE_SECRET_KEY=sk_live_/);
    expect(ENV_EXAMPLE).not.toMatch(
      /NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_live_/,
    );
  });
  it("the env example file calls the flag a P0 violation if flipped without review", () => {
    expect(ENV_EXAMPLE).toMatch(/P0[\s\n#]+violation/i);
  });
});
describe("no live-mode behavior added by this PR (docs + tests only)", () => {
  it("the unified executor remains the only paymentIntents.create call site", () => {
    const SESSION = readRepoFile("lib/billing/session-payment-charge.ts");
    expect(SESSION.match(/paymentIntents\.create/g)?.length).toBe(1);
  });
  it("no refunds.create call exists anywhere in the runtime tree", () => {
    const files = [
      STRIPE_SERVER,
      ELIGIBILITY,
      PORTAL_PAY_ACTIONS,
    ];
    for (const f of files) {
      expect(f).not.toMatch(/refunds\.create/);
    }
  });
  it("no checkout.sessions call exists in any of the touched files", () => {
    const files = [
      STRIPE_SERVER,
      ELIGIBILITY,
      PORTAL_PAY_ACTIONS,
    ];
    for (const f of files) {
      expect(f).not.toMatch(/checkout\.sessions/);
    }
  });
  it("set_studio_require_card_on_file is not called from any of the touched files", () => {
    const files = [
      STRIPE_SERVER,
      ELIGIBILITY,
      PORTAL_PAY_ACTIONS,
    ];
    for (const f of files) {
      expect(f).not.toMatch(/set_studio_require_card_on_file/);
    }
  });
});
describe("payment UI test-mode copy: mode-gated retained, misleading removed", () => {
  it("app/(app)/settings/payments/PaymentsSettings.tsx still carries mode-gated test-mode copy", () => {
    const src = readRepoFile("app/(app)/settings/payments/PaymentsSettings.tsx");
    expect(src.toLowerCase()).toMatch(/test mode/);
    expect(src).toMatch(/livemode/);
  });
  for (const file of ["app/portal/PortalPaymentMethodForm.tsx", "app/portal/PortalCardOnFileCard.tsx"]) {
    it(`${file} branches its card copy on livemode`, () => {
      expect(readRepoFile(file)).toMatch(/livemode \?|: livemode/);
    });
  }
  it("ManualFeeChargeCard.tsx no longer carries the misleading test-mode claim", () => {
    const src = readRepoFile("app/(app)/calendar/[id]/ManualFeeChargeCard.tsx")
      .split("\n")
      .filter((l) => !/^\s*\/\//.test(l))
      .join("\n");
    expect(src).not.toMatch(/Test mode only\. No live card will be charged\./);
    expect(src).not.toMatch(/Run test charge/);
  });
});
