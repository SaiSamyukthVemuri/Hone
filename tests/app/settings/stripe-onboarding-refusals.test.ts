import { beforeEach, describe, expect, it, vi } from "vitest";

const S = vi.hoisted(() => ({
  createOrLoad: vi.fn(),
  link: vi.fn(),
  dashboard: vi.fn(),
  settings: null as Record<string, unknown> | null,
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { id: "studio-1" } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const b: Record<string, unknown> = {};
    for (const m of ["from", "select", "eq"]) b[m] = () => b;
    b.maybeSingle = async () => ({ data: S.settings, error: null });
    return b;
  },
}));
vi.mock("@/lib/stripe/account", () => ({
  createOrLoadConnectedAccountForStudio: () => S.createOrLoad(),
  createConnectOnboardingLink: () => S.link(),
  createExpressDashboardLoginLink: () => S.dashboard(),
  refreshAccountStatusFromStripe: vi.fn(),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false, getAppOrigin: () => "https://example.test" }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
}));
const { startStripeConnectOnboardingAction, openStripeDashboardAction } = await import("@/app/(app)/settings/payments/actions");
const { StripePlatformUnavailableError } = await import("@/lib/stripe/studio-platform");

beforeEach(() => {
  for (const f of [S.createOrLoad, S.link, S.dashboard]) f.mockReset();
  S.settings = { stripe_account_id: "acct_synthetic", stripe_charges_enabled: true, stripe_payouts_enabled: true };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("Connect with Stripe names the reason when retrying cannot help", () => {
  it.each([
    ["missing", /country is not set yet\. Set it in Settings, under Country & currency/],
    ["platform_not_configured", /not available for this studio's payment country yet/],
    ["platform_mismatch", /does not match its Stripe account\. Contact Hone support/],
  ] as const)("%s", async (reason, expected) => {
    S.createOrLoad.mockRejectedValue(new StripePlatformUnavailableError(reason));
    const result = await startStripeConnectOnboardingAction();
    expect(result).toEqual({ ok: false, error: expect.stringMatching(expected) });
    expect(result.error).not.toMatch(/check your connection|try again/i);
    expect(S.link).not.toHaveBeenCalled();
  });

  it("a settings read that failed is worth another try, and says so", async () => {
    S.createOrLoad.mockRejectedValue(new StripePlatformUnavailableError("read_failed"));
    expect(await startStripeConnectOnboardingAction()).toEqual({ ok: false, error: expect.stringMatching(/try again/i) });
  });

  it("onboarding already open in another window reaches the owner", async () => {
    const message = "Stripe onboarding is already starting in another window. Refresh in a few seconds.";
    S.createOrLoad.mockRejectedValue(new Error(message));
    expect(await startStripeConnectOnboardingAction()).toEqual({ ok: false, error: message });
  });

  it("an unknown failure still throws without its own text", async () => {
    S.createOrLoad.mockRejectedValue(new Error("Stripe said: acct_1XYZ secret_detail"));
    await expect(startStripeConnectOnboardingAction()).rejects.toThrow(/^Stripe could not complete that action\. Please try again\.$/);
  });

  it("success still leaves for Stripe", async () => {
    S.createOrLoad.mockResolvedValue({ stripeAccountId: "acct_synthetic" });
    S.link.mockResolvedValue("https://connect.example.test/setup");
    await expect(startStripeConnectOnboardingAction()).rejects.toMatchObject({ digest: expect.stringContaining("https://connect.example.test/setup") });
  });
});

describe("Open Stripe dashboard names the reason too", () => {
  it("before setup is finished", async () => {
    S.settings = { stripe_account_id: "acct_synthetic", stripe_charges_enabled: false, stripe_payouts_enabled: false };
    expect(await openStripeDashboardAction()).toEqual({ ok: false, error: "Stripe dashboard is available after onboarding is complete." });
  });

  it("when the studio's payment country is not available", async () => {
    S.dashboard.mockRejectedValue(new StripePlatformUnavailableError("platform_not_configured"));
    expect(await openStripeDashboardAction()).toEqual({ ok: false, error: expect.stringMatching(/not available for this studio's payment country yet/) });
  });
});
