import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type { Studio } from "@/lib/types/database";

// The Hone subscription is USD for every studio, independent of the studio's treatment currency. One Canadian
// studio (payment jurisdiction CA/CAD): its client charge is formatted and sent to Stripe in CAD, while its own subscription page
// shows the plan price and invoice totals in USD. Synthetic ids and fakes only.
const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const PRACTITIONER = "44444444-4444-4444-8444-444444444444";
const SESSION = "55555555-5555-4555-8555-555555555555";
const APPOINTMENT = "66666666-6666-4666-8666-666666666666";
const AMOUNT = 12000;
const CA = { payment_country: "CA", payment_currency: "cad" };

const h = vi.hoisted(() => ({
  createParams: [] as Array<Record<string, unknown>>,
  rows: {} as Record<string, unknown>,
  status: vi.fn(), ids: vi.fn(), actor: vi.fn(), profile: vi.fn(), invoices: vi.fn(),
}));
const fakeStripe = {
  paymentIntents: {
    create: async (params: Record<string, unknown>) => {
      h.createParams.push(params);
      return {
        id: "pi_test", status: "succeeded", amount: params.amount, currency: params.currency,
        latest_charge: "ch_test", customer: "cus_test", livemode: false, metadata: params.metadata,
      };
    },
    retrieve: async () => { throw new Error("retrieve must not be reached"); },
    cancel: async () => { throw new Error("cancel must not be reached"); },
  },
};
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false, getStripe: () => fakeStripe }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({ getSessionPaymentStripe: () => fakeStripe }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => {}, recordOpsAlertDurably: async () => true }));
vi.mock("@/lib/billing/charge-description", () => ({ buildChargeDescription: () => "desc" }));
vi.mock("@/lib/consent/current-card-authorization", () => {
  const signed = async () => ({ kind: "signed_current", signatureId: "sig-1", templateId: "tpl-1", templateVersion: 3, signedAt: "2026-08-01T00:00:00.000Z" });
  return { getChargeReadyCardAuthorizationStatus: signed, getCardAuthorizationStatus: signed };
});
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: h.actor }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: "owner-1" } } }) },
  rpc: (fn: string, args: unknown) => h.status(fn, args),
}) }));
vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({ billingProfile: h.profile, billingInvoices: h.invoices, canEditTaxDetails: async () => false }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error("redirect " + url); },
  notFound: () => { throw new Error("404"); },
}));
// One admin client for both paths: the charge reads its tables and claims the attempt; the subscription page reads the
// owner's billing provider ids.
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Record<string, unknown> = {};
      let isUpdate = false;
      const read = () => ({ data: h.rows[table] ?? null, error: null });
      q.select = () => (isUpdate ? Promise.resolve({ data: [{ id: ATTEMPT }], error: null }) : q);
      for (const m of ["eq", "is", "in", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => read();
      q.single = async () => read();
      q.then = (resolve: (v: unknown) => unknown) => resolve(isUpdate ? { data: [{ id: ATTEMPT }], error: null } : read());
      q.update = () => { isUpdate = true; return q; };
      q.insert = () => { throw new Error(`unexpected insert on ${table}`); };
      return q;
    },
    rpc: async (name: string, args: unknown) => {
      if (name !== "claim_session_payment_charge_attempt") return h.ids(name, args);
      const row = h.rows.payment_charge_attempts as Record<string, unknown>;
      return {
        data: [{
          result: "claimed", attempt_id: ATTEMPT, studio_id: STUDIO, client_id: CLIENT, session_id: SESSION,
          appointment_id: APPOINTMENT, charge_reason: "session_payment", amount_cents: AMOUNT, currency: row.currency,
          client_payment_method_id: "cpm-1", card_authorization_signature_id: "sig-1", stripe_account_id: "acct_test",
          stripe_customer_id: "cus_test", stripe_payment_method_id: "pm_test", stripe_payment_intent_id: null,
          stripe_idempotency_key: null, status_before_claim: "ready", updated_at: new Date().toISOString(),
        }],
        error: null,
      };
    },
  }),
}));

const { runSessionPaymentCharge } = await import("@/lib/billing/session-payment-charge");
const { getStudioPaymentJurisdiction } = await import("@/lib/billing/payment-jurisdiction-server");
const { formatMoney } = await import("@/lib/billing/payment-jurisdiction");
const { default: SubscriptionPage } = await import("@/app/(app)/settings/subscription/page");

const studio = { id: STUDIO, name: "Maple Studio", timezone: "America/Toronto" } as Studio;

beforeEach(() => {
  h.createParams = [];
  h.rows = {
    payment_charge_attempts: {
      id: ATTEMPT, studio_id: STUDIO, charge_reason: "session_payment", client_id: CLIENT, session_id: SESSION,
      appointment_id: APPOINTMENT, amount_cents: AMOUNT, currency: "cad", status: "ready",
      stripe_livemode: false, client_payment_method_id: "cpm-1", card_authorization_signature_id: "sig-1",
      stripe_account_id: "acct_test", stripe_customer_id: "cus_test", stripe_payment_method_id: "pm_test",
      stripe_payment_intent_id: null, stripe_idempotency_key: null, updated_at: "2026-08-01T00:00:00.000Z",
    },
    client_payment_methods: {
      id: "cpm-1", studio_id: STUDIO, client_id: CLIENT, status: "active", stripe_livemode: false,
      stripe_account_id: "acct_test", stripe_customer_id: "cus_test", stripe_payment_method_id: "pm_test",
      card_authorization_signature_id: "sig-1",
    },
    studio_payment_settings: {
      stripe_account_status: "enabled", stripe_charges_enabled: true, stripe_account_id: "acct_test",
      stripe_livemode: false, stripe_account_country: "CA", stripe_account_country_conflict: null,
    },
    studio_payment_jurisdictions: CA,
    client_stripe_customers: { stripe_customer_id: "cus_test" },
  };
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  h.actor.mockResolvedValue({ studio, practitioner: { role: "owner" } });
  h.status.mockImplementation(async (fn: string) => fn === "my_hone_billing_status"
    ? { data: { plan: "studio", status: "active", overdue: false, deadline: null } }
    : { data: { owner: "Example owner", can_confirm: true, members: [], invitations: [] } });
  h.ids.mockResolvedValue({ data: { customer: "cus_owner", subscription: "sub_1", invoice: null } });
  h.profile.mockResolvedValue({ monthly: 9900, monthlyPlan: "studio", hasMethod: true, card: { brand: "visa", last4: "4242", expires: "12/2030" }, taxIds: [], renews: 1798200000, ends: null });
  h.invoices.mockResolvedValue({ rows: [{ id: "in_paid", date: 1795600000, total: 9900, currency: "usd",
    status: "paid", pdf: "https://pay.stripe.com/invoice/example/pdf", hosted: null, payable: false, former: false }], next: null });
});

it("a CA/CAD studio charges its client in CAD while its Hone subscription shows USD", async () => {
  const read = await getStudioPaymentJurisdiction(STUDIO);
  expect(read).toEqual({ ok: true, jurisdiction: { country: "CA", currency: "cad" } });
  if (!read.ok) return;
  expect(formatMoney(AMOUNT, read.jurisdiction.currency)).toBe("$120.00 CAD");

  const charge = await runSessionPaymentCharge({ attemptId: ATTEMPT, studioId: STUDIO, practitionerId: PRACTITIONER } as never);
  expect(charge).toMatchObject({ ok: true });
  expect(h.createParams).toHaveLength(1);
  expect(h.createParams[0]).toMatchObject({ amount: AMOUNT, currency: "cad" });

  const html = renderToStaticMarkup(await SubscriptionPage({ searchParams: Promise.resolve({}) }));
  expect(h.ids).toHaveBeenCalledWith("read_hone_billing_provider_ids", expect.objectContaining({ p_studio: STUDIO }));
  expect(html).toContain("Maple Studio");
  expect(html).toContain("$99 USD/month");
  expect(html).toContain("$49 USD/month");
  expect(html).toContain("$99.00 USD");
  expect(html).not.toContain("CAD");
});
