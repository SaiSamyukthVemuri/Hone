import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillingEvent } from "@/lib/subscriptions/billing-client";
import { ENV_ON, SOLO_PRICE, subscription, taxed, untaxed } from "./helpers/fake-billing-client";

// Synthetic ids only. A paid first or renewal invoice that Hone does not apply (for example one marked paid outside Stripe)
// left no row and no alert, so the studio could lock although Stripe shows the invoice paid. It must leave one stored
// alert, through the real webhook route.

const ATTEMPT = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const EVENT = "paid_invoice_not_applied_for_operator";

type Row = Record<string, unknown> & { id: string; event: string };
const S = vi.hoisted(() => ({
  rows: [] as Row[],
  rpcs: [] as string[],
  outcome: "recorded",
  known: { data: false, error: null } as { data: unknown; error: unknown },
  type: "invoice.paid",
  invoice: {} as Record<string, unknown>,
  sub: {} as Record<string, unknown>,
  insertFails: false,
  email: vi.fn(async () => undefined),
}));

vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: S.email }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string) => {
      S.rpcs.push(fn);
      if (fn === "hone_billing_invoice_known") return S.known;
      if (fn === "read_hone_renewal_invoices_to_reconcile") return { data: [], error: null };
      return { data: S.outcome, error: null };
    },
    from: () => ({
      insert: async (row: Row) => {
        if (S.insertFails) return { error: { code: "57014" } };
        const id = row.id ?? `generated-${S.rows.length}`;
        if (S.rows.some((r) => r.id === id)) return { error: { code: "23505" } };
        S.rows.push({ ...row, id });
        return { error: null };
      },
    }),
  }),
}));
vi.mock("@/lib/subscriptions/billing-client", () => ({
  createBillingStripeClient: () => ({
    constructEvent: (raw: string): BillingEvent => ({
      id: raw, type: S.type, created: 1_800_000_000, livemode: false,
      object: { id: "in_a", mode: null, client_reference_id: null, subscription: "sub_a", metadata: {} },
    }),
    readInvoice: async () => S.invoice,
    retrieveSubscription: async () => S.sub,
  }),
}));

const { POST } = await import("@/app/api/billing/webhook/route");
const deliver = (id = "evt_a") => POST(new Request("http://localhost/api/billing/webhook", {
  method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: id,
}));
const metadata = { hone_attempt_id: ATTEMPT, hone_user_id: USER, hone_plan: "solo" };

let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  S.rows.length = 0;
  S.rpcs.length = 0;
  S.outcome = "recorded";
  S.known = { data: false, error: null };
  S.type = "invoice.paid";
  S.insertFails = false;
  S.email.mockClear();
  S.invoice = {
    id: "in_a", subscription: "sub_a", customer: "cus_a", reason: "subscription_cycle", status: "paid", currency: "usd",
    ...untaxed(), live: false, price: SOLO_PRICE,
  };
  S.sub = { ...subscription({ id: "sub_a", customer: "cus_a", metadata }) };
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  logs.mockRestore();
  vi.unstubAllEnvs();
});

describe("a paid Hone invoice that is not applied leaves one stored alert", () => {
  it.each([
    ["short of the total, with no credit that explains it", { amountPaid: 2900, collected: 2900 }],
    ["paid with nothing, with no credit that explains it", { amountPaid: 0, collected: 0 }],
    ["short of the total by more than the credit used", { creditUsed: 1900, amountPaid: 2900, collected: 2900 }],
    ["marked paid outside Stripe", { collected: 0 }],
  ])("a renewal %s", async (_label, over) => {
    Object.assign(S.invoice, over);
    expect((await deliver()).status).toBe(200);
    expect(S.rpcs.filter((fn) => fn !== "hone_billing_invoice_known")).toEqual([]);
    expect(S.rows).toHaveLength(1);
    expect(S.rows[0]).toMatchObject({
      severity: "critical", event: EVENT, stripe_event_id: "evt_a", studio_id: null,
      safe_details: { attempt_id: ATTEMPT, subscription_id: "sub_a", invoice_id: "in_a", reason: "not_fully_collected" },
    });
    expect(JSON.stringify(S.rows[0])).not.toMatch(new RegExp(`@|cus_a|${USER}`));
  });

  it.each([
    ["part of the total", { creditUsed: 2000, amountPaid: 2900, collected: 2900 }],
    ["the whole total", { creditUsed: 4900, amountPaid: 0, collected: 0 }],
    ["a credit note given before payment", { creditNotes: 1000, amountPaid: 3900, collected: 3900 }],
    ["an earlier debt collected on this invoice", { creditUsed: -700, amountPaid: 5600, collected: 5600 }],
  ])("CONTROL: a renewal is applied when Stripe's own credit explains the difference: %s", async (_label, over) => {
    Object.assign(S.invoice, over);
    expect((await deliver()).status).toBe(200);
    expect(S.rpcs).toContain("apply_hone_billing_invoice");
    expect(S.rows).toEqual([]);
  });

  it("a restart's first invoice short of the total", async () => {
    Object.assign(S.invoice, { reason: "subscription_create", amountPaid: 2900, collected: 2900 });
    await deliver();
    expect(S.rows.map((r) => r.event)).toEqual([EVENT]);
  });

  it.each([
    ["a changed quantity", () => { (S.sub.items as Array<{ quantity: number }>)[0].quantity = 2; }, "subscription_not_recognized", ATTEMPT],
    ["no signup id on the subscription", () => { S.sub.metadata = { hone_user_id: USER }; }, "subscription_not_recognized", null],
    ["another customer on the invoice", () => { S.invoice.customer = "cus_b"; }, "subscription_not_recognized", ATTEMPT],
    ["a malformed restart id", () => { S.sub.metadata = { ...metadata, hone_restart_id: "x" }; }, "restart_not_recognized", ATTEMPT],
    ["a first invoice of an expired subscription", () => { S.invoice.reason = "subscription_create"; S.sub.status = "incomplete_expired"; }, "subscription_status", ATTEMPT],
  ])("%s", async (_label, change, reason, attempt) => {
    change();
    expect((await deliver()).status).toBe(200);
    expect(S.rpcs.filter((fn) => fn !== "hone_billing_invoice_known")).toEqual([]);
    expect(S.rows).toHaveLength(1);
    expect(S.rows[0].safe_details).toMatchObject({ invoice_id: "in_a", reason });
    expect((S.rows[0].safe_details as Record<string, unknown>).attempt_id ?? null).toBe(attempt);
  });

  it("no alert for an invoice Hone carried out already, and Stripe is asked again when Hone cannot tell", async () => {
    Object.assign(S.invoice, { amountPaid: 2900, collected: 2900 });
    S.known = { data: true, error: null };
    expect((await deliver()).status).toBe(200);
    expect(S.rows).toEqual([]);
    S.known = { data: null, error: { message: "x" } };
    expect((await deliver()).status).toBe(503);
    expect(S.rows).toEqual([]);
  });

  it("a redelivery and a later event for the same invoice add no second alert or email", async () => {
    Object.assign(S.invoice, { amountPaid: 2900, collected: 2900 });
    await deliver();
    await deliver();
    S.type = "invoice.payment_failed";
    expect((await deliver("evt_b")).status).toBe(200);
    expect(S.rows).toHaveLength(1);
    expect(S.email).toHaveBeenCalledTimes(1);
  });

  it("a different reason on the same invoice leaves its own alert, so a resend after a repair is never silent", async () => {
    S.sub.metadata = { ...metadata, hone_restart_id: "x" };
    await deliver();
    S.sub.metadata = metadata;
    Object.assign(S.invoice, { amountPaid: 2900, collected: 2900 });
    await deliver();
    expect(S.rows.map((r) => (r.safe_details as { reason: string }).reason)).toEqual(["restart_not_recognized", "not_fully_collected"]);
    expect(S.email).toHaveBeenCalledTimes(2);
  });

  it("an alert that cannot be stored answers 503 until a redelivery stores it", async () => {
    Object.assign(S.invoice, { amountPaid: 2900, collected: 2900 });
    S.insertFails = true;
    expect((await deliver()).status).toBe(503);
    S.insertFails = false;
    expect((await deliver()).status).toBe(200);
    expect(S.rows).toHaveLength(1);
  });

  it("a paid zero-total renewal and an unknown price each leave one alert however often they arrive", async () => {
    Object.assign(S.invoice, { total: 0, amountPaid: 0, collected: 0 });
    await deliver();
    await deliver("evt_b");
    expect(S.rows.map((r) => r.event)).toEqual(["paid_invoice_unrecognized_for_operator"]);
  });

  it("CONTROL: a fully paid renewal is applied, and an unpaid or foreign invoice stays silent", async () => {
    expect((await deliver()).status).toBe(200);
    expect(S.rpcs).toContain("apply_hone_billing_invoice");
    Object.assign(S.invoice, { status: "open", amountPaid: 0, collected: 0 });
    expect((await deliver("evt_b")).status).toBe(200);
    Object.assign(S.invoice, { status: "paid", amountPaid: 900, collected: 900, total: 900, price: "price_other" });
    S.sub.metadata = {};
    expect((await deliver("evt_c")).status).toBe(200);
    expect(S.rows).toEqual([]);
  });
});

describe("a failed renewal the database refuses leaves one stored alert", () => {
  beforeEach(() => {
    S.outcome = "refused";
    S.type = "invoice.payment_failed";
    Object.assign(S.invoice, { status: "open", amountPaid: 0, collected: 0 });
  });

  it("says a failed renewal was not recorded, once per invoice, however often Stripe retries the card", async () => {
    expect((await deliver()).status).toBe(200);
    expect((await deliver("evt_b")).status).toBe(200);
    expect(S.rows).toHaveLength(1);
    expect(S.rows[0]).toMatchObject({
      severity: "critical", event: "failed_renewal_refused_for_operator", stripe_event_id: "evt_a",
      safe_details: { attempt_id: ATTEMPT, subscription_id: "sub_a", invoice_id: "in_a" },
    });
    expect(S.rows[0].message).toMatch(/failed renewal/i);
    expect(S.rows[0].message).not.toMatch(/^A paid/);
  });

  it("answers 503 while the alert cannot be stored", async () => {
    S.insertFails = true;
    expect((await deliver()).status).toBe(503);
  });
});
