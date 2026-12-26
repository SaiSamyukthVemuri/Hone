import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import { ENV_ON, subscription, untaxed } from "./helpers/fake-billing-client";

// Synthetic ids only, through the real webhook route. Hone records a renewal first and looks at the older invoices after it.
// When that second step fails, Stripe sends the event again and the database answers "duplicate": the step must still finish.

const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const EVENT = "renewal_written_off_still_locked";
const JAN = 1_790_000_000;
const MONTH = 30 * 86_400;

type Row = Record<string, unknown> & { id: string; event: string };
type Invoice = { status: "paid" | "open" | "void" | "uncollectible"; created: number };
const S = vi.hoisted(() => ({
  alerts: [] as Row[],
  applied: new Set<string>(),
  renewals: new Map<string, boolean>(),
  stripe: {} as Record<string, Invoice>,
  insertError: null as null | { code: string } | "throw",
  unreadable: null as string | null,
  voided: [] as Record<string, unknown>[],
  email: vi.fn(async () => undefined),
}));

vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: S.email }));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, string>) => {
      if (fn === "apply_hone_billing_invoice") {
        if (S.applied.has(args.p_event)) return { data: "duplicate", error: null };
        S.applied.add(args.p_event);
        S.renewals.set(args.p_invoice, S.renewals.get(args.p_invoice) === true || args.p_kind === "renewal_paid");
        return { data: "recorded", error: null };
      }
      if (fn === "read_hone_renewal_invoices_to_reconcile")
        return { data: [...S.renewals].map(([invoice_id, paid]) => ({ invoice_id, paid })), error: null };
      if (fn === "record_hone_renewal_invoice_written_off") return { data: "recorded", error: null };
      if (fn === "record_hone_renewal_invoice_voided") {
        S.voided.push(args);
        S.renewals.delete(args.p_invoice);
        return { data: "voided", error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    from: (table: string) => {
      if (table !== "ops_alerts") throw new Error(`unexpected table ${table}`);
      return {
        insert: async (row: Row) => {
          if (S.insertError === "throw") throw new Error("fetch failed");
          if (S.insertError) return { error: S.insertError };
          const id = row.id ?? `generated-${S.alerts.length}`;
          if (S.alerts.some((r) => r.id === id)) return { error: { code: "23505" } };
          S.alerts.push({ ...row, id });
          return { error: null };
        },
      };
    },
  }),
}));

vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({
    constructEvent: (raw: string): BillingEvent => {
      const { id, type, invoice } = JSON.parse(raw) as { id: string; type: BillingEvent["type"]; invoice: string };
      return { id, type, created: 1_800_000_000, livemode: false,
        object: { id: invoice, mode: null, client_reference_id: null, subscription: "sub_a", metadata: {} } };
    },
    readInvoice: async (id: string) => {
      if (S.unreadable === id) throw new Error("stripe down");
      const { status, created } = S.stripe[id];
      const paid = status === "paid" ? 4900 : 0;
      return { id, subscription: "sub_a", customer: "cus_a", reason: "subscription_cycle", status, created, currency: "usd",
        ...untaxed(), amountPaid: paid, collected: paid, live: false, price: ENV_ON.HONE_STRIPE_PRICE_SOLO };
    },
    retrieveSubscription: async () => subscription({
      id: "sub_a", customer: "cus_a", metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" },
    }),
  }),
}));

const { POST } = await import("@/app/api/billing/webhook/route");

const deliver = async (id: string, type: "invoice.paid" | "invoice.payment_failed", invoice: string) =>
  (await POST(new Request("http://localhost/api/billing/webhook", {
    method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: JSON.stringify({ id, type, invoice }),
  }))).status;

let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  S.alerts.length = 0;
  S.voided.length = 0;
  S.applied.clear();
  S.renewals.clear();
  S.stripe = {};
  S.insertError = null;
  S.unreadable = null;
  S.email.mockClear();
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  logs.mockRestore();
  vi.unstubAllEnvs();
});

describe("a paid studio still locked by an older written-off invoice", () => {
  beforeEach(() => {
    S.renewals.set("in_jan", false);
    S.stripe = { in_jan: { status: "uncollectible", created: JAN }, in_feb: { status: "paid", created: JAN + MONTH } };
  });

  it.each([["is refused", { code: "57014" }], ["throws", "throw" as const]])(
    "when storing the alert %s, the retry stores it and a third delivery adds nothing",
    async (_label, failure) => {
      S.insertError = failure;
      expect(await deliver("evt_feb", "invoice.paid", "in_feb")).toBe(503);
      expect(S.alerts).toHaveLength(0);
      S.insertError = null;
      expect(await deliver("evt_feb", "invoice.paid", "in_feb")).toBe(200);
      expect(S.alerts).toHaveLength(1);
      expect(S.alerts[0]).toMatchObject({
        severity: "critical", event: EVENT, stripe_event_id: "evt_feb",
        safe_details: { attempt_id: ATTEMPT, subscription_id: "sub_a", invoice_id: "in_jan" },
      });
      S.email.mockClear();
      expect(await deliver("evt_feb", "invoice.paid", "in_feb")).toBe(200);
      expect(S.alerts).toHaveLength(1);
      expect(S.email).not.toHaveBeenCalled();
    },
  );

  it("alerts once for one written-off invoice, however many renewals are paid after it", async () => {
    expect(await deliver("evt_feb", "invoice.paid", "in_feb")).toBe(200);
    S.stripe.in_mar = { status: "paid", created: JAN + 2 * MONTH };
    expect(await deliver("evt_mar", "invoice.paid", "in_mar")).toBe(200);
    expect(S.alerts).toHaveLength(1);
    expect(S.email).toHaveBeenCalledTimes(1);
  });

  it("alerts too when the news of the failure arrives after the later renewal was paid", async () => {
    S.renewals.clear();
    expect(await deliver("evt_feb", "invoice.paid", "in_feb")).toBe(200);
    expect(S.alerts).toHaveLength(0);
    expect(await deliver("evt_jan", "invoice.payment_failed", "in_jan")).toBe(200);
    expect(S.alerts).toHaveLength(1);
  });
});

it("an old paid event sent again by hand raises no alert about a newer written-off invoice", async () => {
  S.stripe = { in_jan: { status: "paid", created: JAN }, in_feb: { status: "uncollectible", created: JAN + MONTH } };
  expect(await deliver("evt_jan", "invoice.paid", "in_jan")).toBe(200);
  S.renewals.set("in_feb", false);
  expect(await deliver("evt_jan", "invoice.paid", "in_jan")).toBe(200);
  expect(S.alerts).toEqual([]);
});

it("a failed renewal clears an older voided invoice on the retry when Stripe could not be read the first time", async () => {
  S.renewals.set("in_jan", false).set("in_feb", true);
  S.stripe = {
    in_jan: { status: "void", created: JAN }, in_feb: { status: "paid", created: JAN + MONTH }, in_mar: { status: "open", created: JAN + 2 * MONTH },
  };
  S.unreadable = "in_feb";
  expect(await deliver("evt_mar", "invoice.payment_failed", "in_mar")).toBe(503);
  expect(S.voided).toEqual([]);
  S.unreadable = null;
  expect(await deliver("evt_mar", "invoice.payment_failed", "in_mar")).toBe(200);
  expect(S.voided).toEqual([{ p_attempt: ATTEMPT, p_invoice: "in_jan", p_paid_invoice: "in_feb", p_event: "evt_mar" }]);
});
