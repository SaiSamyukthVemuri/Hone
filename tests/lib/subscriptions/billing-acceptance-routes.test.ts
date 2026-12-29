import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Controlled live acceptance: with public signup off and a buyer list set, the billing webhook and the subscription
// crons must run, or a listed buyer's paid invoice would be answered 404 and the studio never provisioned.
// With both off they stay exactly as today. Synthetic values only.

const h = vi.hoisted(() => ({ rpc: vi.fn(), change: vi.fn(), welcome: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: h.rpc }) }));
vi.mock("@/lib/subscriptions/subscription-change", () => ({ processSubscriptionChange: h.change }));
vi.mock("@/lib/email/send-studio-welcome", () => ({ drainStudioWelcomes: h.welcome, studioWelcomeDeps: () => ({}) }));
vi.mock("@/lib/email/send-studio-invitation", () => ({ drainStudioMessages: async () => 0, studioMailDeps: () => ({}) }));

import { POST as webhook } from "@/app/api/billing/webhook/route";
import { GET as changes } from "@/app/api/cron/subscription-changes/route";
import { GET as emails } from "@/app/api/cron/subscription-emails/route";

const LIST = "HONE_BILLING_ACCEPTANCE_EMAILS";
const FLAG = "HONE_SELF_SERVE_CHECKOUT_ENABLED";
const cron = (url: string) => new Request(url, { headers: { authorization: "Bearer acceptance-cron" } });
const hook = () =>
  new Request("http://localhost/api/billing/webhook", {
    method: "POST",
    headers: { "stripe-signature": "invalid" },
    body: '{"id":"evt_acceptance"}',
  });

beforeEach(() => {
  vi.resetAllMocks();
  h.welcome.mockResolvedValue(0);
  h.change.mockResolvedValue("idle");
  h.rpc.mockResolvedValue({ data: null, error: null });
  vi.stubEnv("CRON_SECRET", "acceptance-cron");
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", "");
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.example.test");
  vi.stubEnv(FLAG, "");
});
afterEach(() => vi.unstubAllEnvs());

describe("with public signup off and a buyer list set", () => {
  beforeEach(() => vi.stubEnv(LIST, "buyer+acceptance@example.test"));

  it("the billing webhook answers (signature checked), not 404", async () => {
    expect((await webhook(hook())).status).toBe(400);
  });

  it("the subscription-changes cron runs", async () => {
    expect((await changes(cron("http://localhost/api/cron/subscription-changes"))).status).toBe(204);
    expect(h.change).toHaveBeenCalled();
  });

  it("the subscription-emails cron drains the paid-signup alerts", async () => {
    expect(await (await emails(cron("http://localhost/api/cron/subscription-emails"))).json())
      .toEqual({ enabled: false, alerts: 0, welcomes: 0 });
    expect(h.rpc.mock.calls.map((call) => call[0])).toEqual(["claim_hone_paid_signup_alert"]);
  });
});

describe("kill switch pulled with paid studios present: list unset, public signup off, billing runtime flag on", () => {
  beforeEach(() => {
    delete process.env[LIST];
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
  });

  it("the billing webhook still processes (signature checked), not 404", async () => {
    expect((await webhook(hook())).status).toBe(400);
  });

  it("the subscription-changes cron still runs", async () => {
    expect((await changes(cron("http://localhost/api/cron/subscription-changes"))).status).toBe(204);
    expect(h.change).toHaveBeenCalled();
  });

  it("the subscription-emails cron still drains", async () => {
    expect(await (await emails(cron("http://localhost/api/cron/subscription-emails"))).json())
      .toEqual({ enabled: false, alerts: 0, welcomes: 0 });
    expect(h.rpc.mock.calls.map((call) => call[0])).toEqual(["claim_hone_paid_signup_alert"]);
  });
});

describe.each([
  ["unset", undefined],
  ["empty", ""],
  ["malformed", "buyer+acceptance@example.test,*"],
])("with public signup off and the list %s (today's off state)", (_label, value) => {
  beforeEach(() => {
    if (value === undefined) delete process.env[LIST];
    else vi.stubEnv(LIST, value);
  });

  it("the billing webhook is a 404", async () => {
    expect((await webhook(hook())).status).toBe(404);
  });

  it("the subscription-changes cron is a 404 and changes nothing", async () => {
    expect((await changes(cron("http://localhost/api/cron/subscription-changes"))).status).toBe(404);
    expect(h.change).not.toHaveBeenCalled();
  });

  it("the subscription-emails cron only retries welcomes", async () => {
    expect(await (await emails(cron("http://localhost/api/cron/subscription-emails"))).json())
      .toEqual({ enabled: false, welcomes: 0 });
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
