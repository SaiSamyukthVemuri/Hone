import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  refreshThrows: null as Error | null,
  refreshCalls: 0,
}));

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "p1", role: "owner" },
    studio: { id: "11111111-1111-4111-8111-111111111111" },
  }),
}));

vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => false,
  getAppOrigin: () => "https://example.test",
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from() {
      const q: Record<string, unknown> = {};
      const settle = () => ({
        data: { stripe_account_id: "acct_test" },
        error: null,
      });
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => settle();
      q.then = (resolve: (v: unknown) => unknown) => resolve(settle());
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));

vi.mock("@/lib/stripe/account", () => ({
  refreshAccountStatusFromStripe: async () => {
    h.refreshCalls += 1;
    if (h.refreshThrows) throw h.refreshThrows;
    return {
      status: "enabled",
      chargesEnabled: true,
      payoutsEnabled: true,
      onboardingCompletedAt: "2026-01-15T09:00:00.000Z",
      requirementsCurrentlyDue: [],
      requirementsEventuallyDue: [],
    };
  },
  createOrLoadStripeAccount: async () => ({ stripeAccountId: "acct_test" }),
  createAccountOnboardingLink: async () => ({ url: "https://stripe.test/x" }),
  createExpressDashboardLoginLink: async () => ({ url: "https://stripe.test/d" }),
}));

const { refreshStripeStatusAction } = await import(
  "@/app/(app)/settings/payments/actions"
);

const PRESERVE_READ_THROW = new Error(
  "Stripe status refresh could not verify local onboarding state. Try again.",
);

beforeEach(() => {
  h.refreshThrows = null;
  h.refreshCalls = 0;
});

describe("the refresh action on a failed preserve-first-completion read", () => {
  it("reports failure - never a status, never a false success", async () => {
    h.refreshThrows = PRESERVE_READ_THROW;
    const res = await refreshStripeStatusAction();
    expect(res.ok).toBe(false);
    expect("status" in res).toBe(false);
  });

  it("claims nothing about onboarding, and leaks no database text", async () => {
    h.refreshThrows = PRESERVE_READ_THROW;
    const res = await refreshStripeStatusAction();
    const message = res.ok ? "" : res.error;

    expect(message).not.toMatch(/onboard/i);
    expect(message).not.toMatch(/enabled|rejected|restricted/i);
    expect(message).not.toMatch(
      /57014|statement timeout|PGRST|supabase|studio_payment_settings/i,
    );
    expect(message).toBe("Stripe could not complete that action. Please try again.");
  });

  it("the raw thrown message is NOT surfaced verbatim (allowlist holds)", async () => {
    h.refreshThrows = PRESERVE_READ_THROW;
    const res = await refreshStripeStatusAction();
    const message = res.ok ? "" : res.error;
    expect(message).not.toBe(PRESERVE_READ_THROW.message);
  });

  it("CONTROL: a successful refresh still returns the snapshot", async () => {
    const res = await refreshStripeStatusAction();
    expect(res.ok).toBe(true);
    expect(h.refreshCalls).toBe(1);
  });
});
