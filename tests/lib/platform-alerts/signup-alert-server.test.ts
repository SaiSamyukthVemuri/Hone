import { describe, expect, it, vi } from "vitest";

// HON-84: the paid path's entry point (#1878 calls it from the billing webhook and its retry worker). When the server cannot even
// build its admin client, the answer must read as "not settled, call again", never as "already announced" (claimed 0, no skip),
// or the caller would mark a studio's only signup email done without sending it.

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  },
}));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@hone.test>", getResendTransport: () => null }));

describe("sendStudioSignupAlert", () => {
  it("an unbuildable admin client is store_unavailable, not 'nothing to send'", async () => {
    vi.stubEnv("SIGNUP_ALERT_RECIPIENTS", "founder@hone.test");
    const { sendStudioSignupAlert } = await import("@/lib/platform-alerts/signup-alert-server");
    await expect(sendStudioSignupAlert("11111111-2222-4333-8444-555555555555")).resolves.toEqual({
      claimed: 0,
      sent: 0,
      skipped: "store_unavailable",
    });
    vi.unstubAllEnvs();
  });
});
