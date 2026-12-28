import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/subscription-emails/route";
import { ENV_ON, SOLO_PRICE } from "./helpers/fake-billing-client";

const { rpc, readInvoice, readNext, hasTaxPlace, insert, send, sendSignup, welcome } = vi.hoisted(() => ({
  rpc: vi.fn(),
  readInvoice: vi.fn(),
  readNext: vi.fn(),
  hasTaxPlace: vi.fn(),
  insert: vi.fn(),
  send: vi.fn(),
  sendSignup: vi.fn(),
  welcome: vi.fn(),
}));
// The Welcome to Hone drain (0430) has its own tests (tests/lib/email/studio-welcome-email.test.ts); here only its place.
vi.mock("@/lib/email/send-studio-welcome", () => ({ drainStudioWelcomes: welcome, studioWelcomeDeps: () => ({}) }));
vi.mock("@/lib/email/send-studio-invitation", () => ({ drainStudioMessages: async () => 0, studioMailDeps: () => ({}) }));
// HON-84: the one-per-studio signup email (0413) is #1955's; this worker only asks it again for paid studios still owed.
vi.mock("@/lib/platform-alerts/signup-alert-server", () => ({ sendStudioSignupAlert: sendSignup }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc, from: () => ({ insert }) }),
}));
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: async () => undefined }));
vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({ readNoticeInvoice: readInvoice, readRenewalPreview: readNext, hasTaxPlace, billingProfile: async () => ({ card: null }) }),
}));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <billing@example.test>",
  getResendTransport: () => ({ emails: { send } }),
}));

const owner = "delivered+owner@resend.dev";
const request = () =>
  new Request("http://localhost/api/cron/subscription-emails", {
    headers: { authorization: "Bearer sandbox-cron" },
  });
function setup() {
  welcome.mockResolvedValue(0);
  vi.stubEnv("CRON_SECRET", "sandbox-cron");
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", owner);
  vi.stubEnv("HONE_STRIPE_PRICE_SOLO", ENV_ON.HONE_STRIPE_PRICE_SOLO);
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.example.test");
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
describe("subscription mail worker", () => {
  it("a test billing key at the production origin claims and sends nothing", async () => {
    setup();
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.care");
    vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", "");
    rpc.mockResolvedValue({ data: null });
    expect(await (await GET(request())).json()).toMatchObject({ enabled: false });
    expect(rpc).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("requires scheduler authorization, an enabled sandbox and a configured test owner", async () => {
    setup();
    expect((await GET(new Request("http://localhost/"))).status).toBe(401);
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false");
    // Owed Welcome to Hone emails are retried for operator-made studios too, so before the self-serve flag.
    welcome.mockResolvedValueOnce(1);
    expect(await (await GET(request())).json()).toEqual({ enabled: false, welcomes: 1 });
    expect(welcome).toHaveBeenCalledTimes(1);
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
    expect(rpc).not.toHaveBeenCalled();
    // Without the owner test inbox, owner mail stays off; the operator's paid-studio alerts are still drained (none due here).
    vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", "");
    rpc.mockResolvedValueOnce({ data: null });
    expect(await (await GET(request())).json()).toEqual({ enabled: false, alerts: 0, welcomes: 0 });
    expect(rpc.mock.calls.map((call) => call[0])).toEqual(["claim_hone_paid_signup_alert"]);
  });
  it("sends the verified owner's receipt, then acknowledges the provider acceptance", async () => {
    setup();
    rpc
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({
        data: {
          id: "notice-1",
          kind: "receipt",
          lease: "worker-1",
          recipient: owner,
          invoice_id: "in_test",
          customer_id: "cus_test",
          subscription_id: "sub_test",
          timezone: "UTC",
          deadline: null,
          studio_id: "6b1f5d2a-8c3e-4f7a-9b2d-0e1c2a3b4c5d",
        },
      })
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: null });
    readInvoice.mockResolvedValue({
      id: "in_test",
      live: false,
      customer: "cus_test",
      subscription: "sub_test",
      status: "paid",
      amountPaid: 4900,
      credit: 0,
      paidAt: 1795611600,
      number: "TEST-0042",
      price: SOLO_PRICE,
      period: { start: 1795611600, end: 1798203600 },
      hostedUrl: null,
      currency: "usd",
      total: 4900,
      subtotal: 4900,
      tax: 0,
    });
    send.mockResolvedValue({ data: { id: "mail-1" }, error: null });
    const result = await GET(request());
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ accepted: 1, failures: 0, alerts: 0, welcomes: 0 });
    expect(rpc.mock.calls.map((call) => call[0])).toEqual([
      "claim_hone_paid_signup_alert",
      "claim_hone_subscription_notice",
      "authorize_hone_subscription_notice",
      "finish_hone_subscription_notice",
      "claim_hone_subscription_notice",
    ]);
    expect(rpc.mock.calls[1][1]).toEqual({ p_recipient: owner });
    expect(rpc.mock.calls[2][1]).toEqual({
      p_id: "notice-1",
      p_lease: "worker-1",
      p_recipient: owner,
      p_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_deadline: null,
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: owner,
        subject: "[Test] Your Hone subscription receipt",
        text: expect.stringContaining("TEST-0042"),
      }),
      { idempotencyKey: "hone-subscription/notice-1" },
    );
    // #1878 (Codex P2 4819147929): the email's links open the BILLED studio's subscription page for its owner.
    expect(send.mock.calls[0][0].text).toContain(
      "Billing settings: https://hone.example.test/open-studio?studio=6b1f5d2a-8c3e-4f7a-9b2d-0e1c2a3b4c5d&next=/settings/subscription",
    );
    expect(send.mock.calls[0][0].text).not.toMatch(/\.test\/settings\/subscription/);
  });

  const taxNotice = (kind: string) => ({
    id: "notice-t", kind, lease: "worker-1", recipient: owner, invoice_id: "renewal:1:CA/hst", customer_id: "cus_test", subscription_id: "sub_test",
    plan: "solo", timezone: "UTC", deadline: "2027-01-24T12:00:00+00:00", studio_id: "6b1f5d2a-8c3e-4f7a-9b2d-0e1c2a3b4c5d",
  });

  it("sends the email before the first charge with tax from Stripe's next invoice, with a link to the owner's own studio", async () => {
    setup();
    rpc.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: taxNotice("tax_start") })
      .mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: null });
    readNext.mockResolvedValue({ live: false, customer: "cus_test", subscription: "sub_test", currency: "usd", subtotal: 4900, taxes: [{ amount: 637, tax: "CA/hst" }], total: 5537, due: 5537 });
    send.mockResolvedValue({ data: { id: "mail-1" }, error: null });
    expect(await (await GET(request())).json()).toEqual({ accepted: 1, failures: 0, alerts: 0, welcomes: 0 });
    expect(readNext).toHaveBeenCalledWith("sub_test");
    expect(rpc.mock.calls[2][1]).toMatchObject({ p_id: "notice-t", p_deadline: "2027-01-24T12:00:00+00:00" });
    expect(send.mock.calls[0][0].text).toContain("Expected HST: $6.37 USD");
    expect(send.mock.calls[0][0].text).toContain("Check billing details: https://hone.example.test/open-studio?studio=6b1f5d2a-8c3e-4f7a-9b2d-0e1c2a3b4c5d&next=/settings/subscription");
    expect(insert).not.toHaveBeenCalled();
  });

  it("asks Stripe about the address once more, and sends nothing when it is good now", async () => {
    setup();
    rpc.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: taxNotice("tax_address") }).mockResolvedValueOnce({ data: null });
    hasTaxPlace.mockResolvedValue(true);
    expect(await (await GET(request())).json()).toEqual({ accepted: 0, failures: 0, alerts: 0, welcomes: 0 });
    expect(hasTaxPlace).toHaveBeenCalledWith("cus_test");
    expect([send.mock.calls, insert.mock.calls]).toEqual([[], []]);
  });

  it.each(["tax_start", "tax_address", "renewal"])("a %s email that cannot be sent is told to the operator, and stays owed", async (kind) => {
    setup();
    rpc.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: taxNotice(kind) }).mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: null });
    readNext.mockResolvedValue({ live: false, customer: "cus_test", subscription: "sub_test", currency: "usd", subtotal: 4900, taxes: [{ amount: 637, tax: "CA/hst" }], total: 5537, due: 5537 });
    send.mockResolvedValue({ data: null, error: { name: "application_error", statusCode: 500 } });
    insert.mockResolvedValue({ error: null });
    const result = await GET(request());
    expect([result.status, (await result.json()).failures]).toEqual([503, 1]);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert.mock.calls[0][0]).toMatchObject({ event: kind === "renewal" ? "subscription_renewal_notice_failed" : "subscription_tax_notice_failed", severity: "critical", safe_details: { notice: "notice-t", kind } });
    expect(rpc.mock.calls.map((call) => call[0])).not.toContain("finish_hone_subscription_notice");
  });

  it("asks again for a paid studio's signup email the webhook could not settle, and settles it once sent", async () => {
    setup();
    vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", "");
    const studio = "5a0e4e1c-7b55-4d2b-9c43-1f1e2d3c4b5a";
    const attempt = "0c7b1a8e-2f4d-4e6a-9b1c-3d5e7f9a1b2c";
    rpc
      .mockResolvedValueOnce({ data: { attempt, studio, plan: "solo", created: "2026-12-05T14:00:00+00:00" } })
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: null });
    sendSignup.mockImplementation(async (_studio: string, render: () => { subject: string; text: string }) => {
      render();
      return { claimed: 1, sent: 1 };
    });
    expect(await (await GET(request())).json()).toEqual({ enabled: false, alerts: 1, welcomes: 0 });
    expect(rpc.mock.calls.map((call) => call[0])).toEqual([
      "claim_hone_paid_signup_alert",
      "finish_hone_paid_signup_alert",
      "claim_hone_paid_signup_alert",
    ]);
    expect(rpc.mock.calls[1][1]).toEqual({ p_attempt: attempt, p_settled: true });
    expect(sendSignup).toHaveBeenCalledTimes(1);
    expect(sendSignup.mock.calls[0][0]).toBe(studio);
    const message = sendSignup.mock.calls[0][1]();
    expect(message.subject).toBe("Paid Hone studio created (Solo, 2026-12-05 14:00 UTC)");
    expect(message.text).toContain("https://hone.example.test/admin/studios");
    expect(send).not.toHaveBeenCalled();
  });
});

// HON-203: in production every due notice goes to its own studio owner; staging keeps the one test inbox. The mode is decided
// server-side from a positive production signal (the canonical app origin), never from a setting merely being unset.
describe("who the subscription mail worker writes to", () => {
  const PROD = "https://hone.care";
  const studio = "6b1f5d2a-8c3e-4f7a-9b2d-0e1c2a3b4c5d";
  const notice = (id: string, recipient: string) => ({
    id, kind: "receipt", lease: "lease-" + id, recipient, invoice_id: "in_" + id, customer_id: "cus_" + id,
    subscription_id: "sub_" + id, timezone: "UTC", deadline: null, studio_id: studio,
  });
  const invoice = (id: string) => ({
    id: "in_" + id, live: (process.env.HONE_BILLING_STRIPE_SECRET_KEY ?? "").startsWith("sk_live_"), customer: "cus_" + id, subscription: "sub_" + id, status: "paid", amountPaid: 4900,
    paidAt: 1795611600, number: "N-" + id, price: SOLO_PRICE, period: { start: 1795611600, end: 1798203600 }, hostedUrl: null,
    currency: "usd", total: 4900, subtotal: 4900, tax: 0,
  });
  const names = () => rpc.mock.calls.map((call) => call[0]);
  const claims = () => rpc.mock.calls.filter((call) => /claim_hone_(owner_)?subscription_notice/.test(call[0]));
  function mode(origin: string, testRecipient: string) {
    setup();
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", origin);
    vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", testRecipient);
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_live_fixture");
    readInvoice.mockImplementation(async (id: string) => invoice(id.replace(/^in_/, "")));
    send.mockResolvedValue({ data: { id: "mail" }, error: null });
  }

  it("production: each due notice goes to its own owner, exactly once, through the owner claim", async () => {
    mode(PROD, "");
    rpc
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: notice("a", "owner-a@example.test") })
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: notice("b", "owner-b@example.test") })
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: null });
    const result = await GET(request());
    expect(await result.json()).toEqual({ accepted: 2, failures: 0, alerts: 0, welcomes: 0 });
    expect(names()).toEqual([
      "claim_hone_paid_signup_alert",
      "claim_hone_owner_subscription_notice", "authorize_hone_subscription_notice", "finish_hone_subscription_notice",
      "claim_hone_owner_subscription_notice", "authorize_hone_subscription_notice", "finish_hone_subscription_notice",
      "claim_hone_owner_subscription_notice",
    ]);
    for (const call of claims()) expect(call[1] ?? {}).toEqual({});
    expect(send.mock.calls.map((call) => [call[0].to, call[1].idempotencyKey])).toEqual([
      ["owner-a@example.test", "hone-subscription/a"],
      ["owner-b@example.test", "hone-subscription/b"],
    ]);
    for (const call of send.mock.calls) {
      expect(call[0].subject).not.toMatch(/\[Test\]/);
      expect(call[0].text).not.toMatch(/Sandbox billing email/);
    }
    expect(rpc.mock.calls[2][1]).toMatchObject({ p_id: "a", p_lease: "lease-a", p_recipient: "owner-a@example.test" });
    expect(rpc.mock.calls[5][1]).toMatchObject({ p_id: "b", p_lease: "lease-b", p_recipient: "owner-b@example.test" });
  });

  it("production: a second run with nothing due sends nothing, and a notice the database will not authorize is never sent", async () => {
    mode(PROD, "");
    rpc.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: null });
    expect(await (await GET(request())).json()).toEqual({ accepted: 0, failures: 0, alerts: 0, welcomes: 0 });
    rpc.mockReset();
    rpc
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: notice("a", "owner-a@example.test") })
      .mockResolvedValueOnce({ data: false })
      .mockResolvedValueOnce({ data: null });
    await GET(request());
    expect(send).not.toHaveBeenCalled();
    expect(names()).not.toContain("finish_hone_subscription_notice");
  });

  it.each([
    ["staging", "https://staging.hone.example.test"],
    ["production with a test inbox set", PROD],
  ])("%s with a test inbox: only notices addressed to that inbox are claimed and sent", async (_label, origin) => {
    mode(origin, owner);
    rpc
      .mockResolvedValueOnce({ data: null })
      .mockResolvedValueOnce({ data: notice("a", owner) })
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: null });
    expect(await (await GET(request())).json()).toEqual({ accepted: 1, failures: 0, alerts: 0, welcomes: 0 });
    expect(names()).not.toContain("claim_hone_owner_subscription_notice");
    for (const call of claims()) expect(call).toEqual(["claim_hone_subscription_notice", { p_recipient: owner }]);
    expect(send.mock.calls.map((call) => call[0].to)).toEqual([owner]);
  });

  it.each([
    "https://staging.hone.example.test",
    "http://localhost:3000",
    "https://hone.care.example.test",
    "http://hone.care",
    "https://www.hone.care",
  ])("%s with no test inbox: no notice is claimed and nothing is sent", async (origin) => {
    mode(origin, "");
    rpc.mockResolvedValue({ data: null });
    expect(await (await GET(request())).json()).toEqual({ enabled: false, alerts: 0, welcomes: 0 });
    expect(claims()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});

// #2153 review P3: a production build with no app origin at all (getRequiredAppOrigin throws) is not production; nothing is
// claimed or sent.
describe("the subscription mail worker with no app origin", () => {
  it("claims and sends nothing", async () => {
    setup();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "");
    vi.stubEnv("VERCEL_URL", "");
    vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", "");
    const { getRequiredAppOrigin } = await import("@/lib/app-origin");
    expect(() => getRequiredAppOrigin()).toThrow();
    rpc.mockResolvedValue({ data: null });
    expect(await (await GET(request())).json()).toEqual({ enabled: false, alerts: 0, welcomes: 0 });
    expect(rpc.mock.calls.map((call) => call[0]).filter((name) => /subscription_notice/.test(name))).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});
