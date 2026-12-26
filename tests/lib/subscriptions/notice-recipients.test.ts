import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/subscription-emails/route";
import { subscriptionNoticesToOwners, subscriptionTestInboxAllowed } from "@/lib/subscriptions/plans";
import { ENV_ON, SOLO_PRICE } from "./helpers/fake-billing-client";

// Once live billing is explicitly enabled, billing emails reach each studio's verified billing contact (the
// studio's active owner with a confirmed email, as hone_due_subscription_notices already selects). Every test and staging
// environment keeps the single test inbox. Synthetic addresses only; nothing reaches a provider.

const { rpc, readInvoice, send, welcome, alert, openAlerts } = vi.hoisted(() => ({
  rpc: vi.fn(), readInvoice: vi.fn(), send: vi.fn(), welcome: vi.fn(), alert: vi.fn(), openAlerts: vi.fn(),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlertDurably: alert }));
vi.mock("@/lib/email/send-studio-welcome", () => ({ drainStudioWelcomes: welcome, studioWelcomeDeps: () => ({}) }));
vi.mock("@/lib/email/send-studio-invitation", () => ({ drainStudioMessages: async () => 0, studioMailDeps: () => ({}) }));
vi.mock("@/lib/platform-alerts/signup-alert-server", () => ({ sendStudioSignupAlert: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc,
    from: (table: string) => {
      const q = { select: () => q, eq: () => q, is: () => q, limit: () => openAlerts(table) };
      return q;
    },
  }),
}));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: () => ({ readNoticeInvoice: readInvoice }) }));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <billing@example.test>", getResendTransport: () => ({ emails: { send } }) }));

const TEST_INBOX = "delivered+billing@resend.dev";
const request = () => new Request("http://localhost/api/cron/subscription-emails", { headers: { authorization: "Bearer sandbox-cron" } });
const notice = (id: string, recipient: string) => ({
  id, kind: "receipt", lease: `lease-${id}`, recipient, invoice_id: `in_${id}`, customer_id: "cus_x", subscription_id: "sub_x",
  timezone: "UTC", deadline: null, studio_id: "6b1f5d2a-8c3e-4f7a-9b2d-0e1c2a3b4c5d",
});
function setup(key: "sk_live_fixture" | "sk_test_fixture", origin: string, testInbox = TEST_INBOX) {
  welcome.mockResolvedValue(0);
  vi.stubEnv("CRON_SECRET", "sandbox-cron");
  vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "");
  vi.stubEnv("HONE_BILLING_TEST_RECIPIENT", testInbox);
  vi.stubEnv("HONE_STRIPE_PRICE_SOLO", ENV_ON.HONE_STRIPE_PRICE_SOLO);
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", key);
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", origin);
  readInvoice.mockImplementation(async (id: string) => ({
    id, live: key === "sk_live_fixture", customer: "cus_x", subscription: "sub_x", status: "paid", amountPaid: 4900, paidAt: 1795611600,
    number: "INV-1", price: SOLO_PRICE, period: { start: 1795611600, end: 1798203600 }, hostedUrl: null, currency: "usd",
    total: 4900, subtotal: 4900, tax: 0,
  }));
  send.mockResolvedValue({ data: { id: "mail" }, error: null });
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
const names = () => rpc.mock.calls.map((c) => c[0]);

describe("who a subscription notice may reach", () => {
  it("owners only with a live key at Hone's production address", () => {
    const base = { HONE_STRIPE_PRICE_SOLO: SOLO_PRICE };
    expect(subscriptionNoticesToOwners({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_x", NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" })).toBe(true);
    expect(subscriptionNoticesToOwners({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_x", NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" })).toBe(false);
    expect(subscriptionNoticesToOwners({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_x", NEXT_PUBLIC_APP_ORIGIN: "https://staging.example.test" })).toBe(false);
    expect(subscriptionNoticesToOwners({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_x" })).toBe(false);
    expect(subscriptionNoticesToOwners({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "rk_live_x", NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" })).toBe(true);
    expect(subscriptionNoticesToOwners({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "rk_test_x", NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" })).toBe(false);
    expect(subscriptionNoticesToOwners({ ...base, HONE_BILLING_STRIPE_SECRET_KEY: "pk_live_x", NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" })).toBe(false);
  });

  it("live billing at the production address sends each notice to its own verified owner, never to the test inbox", async () => {
    setup("sk_live_fixture", "https://hone.care", "");
    rpc.mockImplementation(async (name: string) => {
      if (name === "claim_hone_owner_subscription_notice") {
        const n = names().filter((x) => x === name).length;
        return { data: n === 1 ? notice("a", "owner-a@example.test") : n === 2 ? notice("b", "owner-b@example.test") : null };
      }
      if (name === "authorize_hone_subscription_notice" || name === "finish_hone_subscription_notice") return { data: true };
      return { data: null };
    });
    expect(await (await GET(request())).json()).toMatchObject({ accepted: 2, failures: 0 });
    expect(names()).not.toContain("claim_hone_subscription_notice");
    expect(rpc.mock.calls.filter((c) => c[0] === "claim_hone_owner_subscription_notice").every((c) => JSON.stringify(c[1]) === "{}")).toBe(true);
    expect(send.mock.calls.map((c) => c[0].to)).toEqual(["owner-a@example.test", "owner-b@example.test"]);
    expect(send.mock.calls.map((c) => c[0].to)).not.toContain(TEST_INBOX);
  });

  it("a live key anywhere else (staging, preview) keeps the single test inbox and never claims owners' notices", async () => {
    setup("sk_live_fixture", "https://staging.example.test");
    rpc.mockImplementation(async (name: string) => {
      if (name === "claim_hone_subscription_notice" && names().filter((x) => x === name).length === 1) return { data: notice("t", TEST_INBOX) };
      if (name === "authorize_hone_subscription_notice" || name === "finish_hone_subscription_notice") return { data: true };
      return { data: null };
    });
    await GET(request());
    expect(names()).not.toContain("claim_hone_owner_subscription_notice");
    expect(rpc.mock.calls.find((c) => c[0] === "claim_hone_subscription_notice")?.[1]).toEqual({ p_recipient: TEST_INBOX });
    expect(send.mock.calls.map((c) => c[0].to)).toEqual([TEST_INBOX]);
  });

  it("test billing never claims owners' notices, with or without a test inbox", async () => {
    for (const inbox of [TEST_INBOX, ""]) {
      setup("sk_test_fixture", "https://staging.example.test", inbox);
      rpc.mockResolvedValue({ data: null });
      await GET(request());
      expect(names()).not.toContain("claim_hone_owner_subscription_notice");
      vi.resetAllMocks();
    }
  });

  it("the test inbox fails closed: a resend.dev test address, or an exact address on HONE_BILLING_TEST_RECIPIENT_ALLOWLIST", () => {
    expect(subscriptionTestInboxAllowed({}, "delivered@resend.dev")).toBe(true);
    expect(subscriptionTestInboxAllowed({}, "Delivered+X@Resend.Dev")).toBe(true);
    expect(subscriptionTestInboxAllowed({}, "owner@example.test")).toBe(false);
    expect(subscriptionTestInboxAllowed({}, "someone@resend.dev.example.test")).toBe(false);
    expect(subscriptionTestInboxAllowed({}, "a@resend.dev,b@example.test")).toBe(false);
    expect(subscriptionTestInboxAllowed({}, "")).toBe(false);
    const allow = { HONE_BILLING_TEST_RECIPIENT_ALLOWLIST: " qa@example.test , ops@example.test " };
    expect(subscriptionTestInboxAllowed(allow, "qa@example.test")).toBe(true);
    expect(subscriptionTestInboxAllowed(allow, "QA@example.test")).toBe(true);
    expect(subscriptionTestInboxAllowed(allow, "qa2@example.test")).toBe(false);
    expect(subscriptionTestInboxAllowed(allow, "delivered@resend.dev")).toBe(true);
  });

  for (const key of ["sk_test_fixture", "sk_live_fixture"] as const) {
    it(`${key}: a test inbox outside resend.dev and the allowlist claims and sends nothing`, async () => {
      setup(key, "https://staging.example.test", "owner@example.test");
      rpc.mockResolvedValue({ data: null });
      expect(await (await GET(request())).json()).toMatchObject({ enabled: false });
      expect(names()).toEqual(["claim_hone_paid_signup_alert"]);
      expect(send).not.toHaveBeenCalled();
    });
  }

  it("the same address is used once the operator lists it on the allowlist", async () => {
    setup("sk_test_fixture", "https://staging.example.test", "owner@example.test");
    vi.stubEnv("HONE_BILLING_TEST_RECIPIENT_ALLOWLIST", "owner@example.test");
    rpc.mockResolvedValue({ data: null });
    await GET(request());
    expect(rpc.mock.calls.find((c) => c[0] === "claim_hone_subscription_notice")?.[1]).toEqual({ p_recipient: "owner@example.test" });
  });

  it("a stalled owner drain (needs_review) raises one critical operator alert, without any address, and sends nothing", async () => {
    setup("sk_live_fixture", "https://hone.care", "");
    rpc.mockImplementation(async (name: string) =>
      name === "claim_hone_owner_subscription_notice" ? { data: { needs_review: true } } : { data: null });
    openAlerts.mockResolvedValue({ data: [], error: null });
    alert.mockResolvedValue(true);
    expect((await GET(request())).status).toBe(503);
    expect(send).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toMatchObject({ severity: "critical", event: "subscription_notice_needs_review" });
    expect(JSON.stringify(alert.mock.calls[0][0])).not.toMatch(/@/);
    expect(openAlerts).toHaveBeenCalledWith("ops_alerts");
  });

  it("an email that may have arrived is never sent again: one alert for a person, then no further try", async () => {
    setup("sk_live_fixture", "https://hone.care", "");
    const id = "7c2e9d14-3b5a-4f60-8e21-9a0b1c2d3e4f";
    let due = false;
    rpc.mockImplementation(async (name: string) => {
      if (name === "claim_hone_owner_subscription_notice") { const data = due ? notice(id, "owner-a@example.test") : null; due = false; return { data }; }
      return { data: name === "authorize_hone_subscription_notice" };
    });
    const open: unknown[] = [];
    openAlerts.mockImplementation(async () => ({ data: open, error: null }));
    alert.mockImplementation(async (input: { event: string }) => { open.push({ id: input.event }); return true; });
    send.mockResolvedValue({ data: null, error: { name: "invalid_idempotent_request", statusCode: 409 } }).mockRejectedValueOnce(new Error("answer lost"));
    const run = async () => { due = true; return (await GET(request())).json(); };

    expect(await run()).toMatchObject({ accepted: 0, failures: 1 });
    expect(alert).not.toHaveBeenCalled();
    expect(await run()).toMatchObject({ accepted: 0, failures: 1 });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toMatchObject({ severity: "critical", event: "subscription_notice_may_have_arrived", dedupeKey: id, safeDetails: { notice: id, kind: "receipt" } });
    expect(alert.mock.calls[0][0].message).toMatch(/may have arrived/);
    expect(JSON.stringify(alert.mock.calls[0][0])).not.toMatch(/@/);
    for (let n = 0; n < 3; n++) expect(await run()).toMatchObject({ accepted: 0, failures: 0 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(names()).not.toContain("finish_hone_subscription_notice");
  });

  it("an alert that could not be stored is raised again at the next try", async () => {
    setup("sk_live_fixture", "https://hone.care", "");
    rpc.mockImplementation(async (name: string) => {
      if (name === "claim_hone_owner_subscription_notice") return { data: names().filter((x) => x === name).length % 2 ? notice("a", "owner-a@example.test") : null };
      return { data: name === "authorize_hone_subscription_notice" };
    });
    openAlerts.mockResolvedValue({ data: null, error: { code: "08006" } });
    alert.mockResolvedValue(false);
    send.mockResolvedValue({ data: null, error: { name: "invalid_idempotent_request", statusCode: 409 } });
    await GET(request());
    await GET(request());
    expect(alert).toHaveBeenCalledTimes(2);
  });

  it("an alert already open for the stall is not raised again", async () => {
    setup("sk_live_fixture", "https://hone.care", "");
    rpc.mockImplementation(async (name: string) =>
      name === "claim_hone_owner_subscription_notice" ? { data: { needs_review: true } } : { data: null });
    openAlerts.mockResolvedValue({ data: [{ id: "open-1" }], error: null });
    expect((await GET(request())).status).toBe(503);
    expect(alert).not.toHaveBeenCalled();
  });
});
