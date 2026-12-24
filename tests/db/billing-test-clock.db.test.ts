import { randomBytes, randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { openStripeTestClient } from "../../scripts/lib/stripe-test-client.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyAuthUser, adminQuery, closePool, userQuery } from "./helpers/harness";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { BILLING_STRIPE_API_VERSION, createBillingStripeClient } from "@/lib/subscriptions/billing-client";

// Renewal, failed renewal and recovery driven by REAL Stripe test clocks through the real billing webhook route.
// Armed only by HONE_DB_STRIPE_TEST_CLOCK=1 with a sk_test_ key and the sandbox's price ids; every ordinary run skips.
// Stripe's own endpoints for the account point elsewhere, so each event is read back from the Events API and POSTed to
// the route here, signed with this run's own webhook secret.
const ARMED = process.env.HONE_DB_STRIPE_TEST_CLOCK === "1";
const KEY = process.env.HONE_BILLING_STRIPE_SECRET_KEY ?? "";
if (ARMED && !KEY.startsWith("sk_test_")) {
  throw new Error("refusing: the test-clock run needs a Stripe test key (sk_test_) in HONE_BILLING_STRIPE_SECRET_KEY");
}
const HOUR = 3600;
const STEP_MS = 6 * 60_000;

type Route = (request: Request) => Promise<Response>;
type Fixture = Awaited<ReturnType<typeof purchase>>;

const stripe = openStripeTestClient(KEY || "sk_test_unarmed", { apiVersion: BILLING_STRIPE_API_VERSION });
const clocks: string[] = [];
const savedEnv: Record<string, string | undefined> = {};
let POST: Route;

async function until<T>(what: string, read: () => Promise<T | null | undefined>, ms = 180_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out waiting for " + what);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

async function advance(clock: string, to: number) {
  await stripe.testHelpers.testClocks.advance(clock, { frozen_time: to });
  await until("test clock " + clock, async () => {
    const c = await stripe.testHelpers.testClocks.retrieve(clock);
    if (c.status === "internal_failure") throw new Error("test clock failed");
    return c.status === "ready" ? c : null;
  });
}

function eventFor(type: string, invoice: string) {
  return until(type + " for " + invoice, async () => {
    const page = await stripe.events.list({ type, limit: 100 });
    return page.data.find((e) => (e.data.object as { id?: string }).id === invoice);
  });
}

async function deliver(event: Stripe.Event) {
  const payload = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: process.env.HONE_BILLING_WEBHOOK_SECRET as string,
  });
  const response = await POST(new Request("http://localhost/api/billing/webhook", {
    method: "POST", body: payload, headers: { "content-type": "application/json", "stripe-signature": signature },
  }));
  return response.status;
}

async function setDefaultCard(customer: string, token: string) {
  const method = await stripe.paymentMethods.attach(token, { customer });
  await stripe.customers.update(customer, { invoice_settings: { default_payment_method: method.id } });
  return method.id;
}

async function cycleInvoice(subscription: string) {
  return until("renewal invoice", async () => {
    const list = await stripe.invoices.list({ subscription, limit: 10 });
    return list.data.find((i) => i.billing_reason === "subscription_cycle" && i.status !== "draft");
  });
}

// One real first purchase: a test-clock customer pays the solo price with a good card, and the route provisions the studio.
async function purchase() {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery(
    "select public.claim_hone_signup($1,'solo','Clock studio','Clock owner','US') as a", [user],
  )).rows[0].a.id as string;
  const clock = await stripe.testHelpers.testClocks.create({ frozen_time: Math.floor(Date.now() / 1000), name: "hone-db-test" });
  clocks.push(clock.id);
  const customer = await stripe.customers.create({ test_clock: clock.id, email: user + "@example.test" });
  await setDefaultCard(customer.id, "pm_card_visa");
  const sub = await stripe.subscriptions.create({
    customer: customer.id,
    items: [{ price: process.env.HONE_STRIPE_PRICE_SOLO as string }],
    metadata: { hone_attempt_id: attempt, hone_user_id: user, hone_plan: "solo" },
  });
  expect(sub.status).toBe("active");
  expect(await deliver(await eventFor("invoice.paid", sub.latest_invoice as string))).toBe(200);
  const row = (await adminQuery(
    "select a.state,a.studio_id,a.subscription_id,a.customer_id,p.id as owner from public.hone_signup_attempts a " +
    "join public.practitioners p on p.studio_id=a.studio_id and p.user_id=a.user_id and p.role='owner' and p.active where a.id=$1",
    [attempt],
  )).rows[0];
  expect(row).toMatchObject({ state: "paid", subscription_id: sub.id, customer_id: customer.id });
  return {
    user, attempt, clock: clock.id, customer: customer.id, sub: sub.id, firstInvoice: sub.latest_invoice as string,
    studio: row.studio_id as string, owner: row.owner as string,
    periodEnd: sub.items.data[0].current_period_end,
  };
}

const billingStatus = async (f: Fixture) =>
  (await userQuery(f.user, "select public.my_hone_billing_status($1) as s", [f.studio])).rows[0].s;
const renewalRow = async (invoice: string) =>
  (await adminQuery(
    "select attempt_id,paid,settled_at,failed_at,former_subscription from public.hone_renewal_invoices where invoice_id=$1",
    [invoice],
  )).rows;
const notices = async (invoice: string) =>
  (await adminQuery("select kind from public.hone_subscription_notices where invoice_id=$1 order by kind", [invoice]))
    .rows.map((r) => r.kind);
const dueNotices = async (invoice: string) =>
  (await adminQuery("select kind,deadline from public.hone_due_subscription_notices where invoice_id=$1 order by kind", [invoice]))
    .rows;

describe.skipIf(!ARMED)("billing webhook against real Stripe test clocks", () => {
  beforeAll(async () => {
    const env = {
      NEXT_PUBLIC_SUPABASE_URL: E2E_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: E2E_SERVICE_ROLE_KEY,
      HONE_SELF_SERVE_CHECKOUT_ENABLED: "false",
      HONE_BILLING_RUNTIME_ENABLED: "true",
      HONE_BILLING_ACCEPTANCE_EMAILS: undefined,
      HONE_BILLING_WEBHOOK_SECRET: "whsec_db" + randomBytes(24).toString("hex"),
      NEXT_PUBLIC_APP_ORIGIN: "http://localhost:3000",
      HONE_E2E_FAKE_RESEND: "1",
      RESEND_API_KEY: undefined,
    };
    for (const [name, value] of Object.entries(env)) {
      savedEnv[name] = process.env[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const name of ["HONE_STRIPE_PRICE_SOLO", "HONE_STRIPE_PRICE_STUDIO"]) {
      if (!process.env[name]) throw new Error(name + " is required for the test-clock run");
    }
    ({ POST } = await import("@/app/api/billing/webhook/route"));
  });

  afterAll(async () => {
    await Promise.allSettled(clocks.map((id) => stripe.testHelpers.testClocks.del(id)));
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await closePool();
  });

  it("with new sales closed the owner can schedule cancellation and undo it before renewal", async () => {
    const { checkoutAllowedFor, billingRuntimeEnabled } = await import("@/lib/subscriptions/plans");
    const { processSubscriptionChange } = await import("@/lib/subscriptions/subscription-change");
    const f = await purchase();
    expect(checkoutAllowedFor(process.env, f.user + "@example.test")).toBe(false);
    expect(billingRuntimeEnabled(process.env)).toBe(true);
    const change = async (target: "cancel" | "resume", version: string | null) => {
      const row = (await userQuery(f.user,
        "select public.request_hone_subscription_change($1,$2,$3,null) as r",
        [f.studio, target, version])).rows[0].r;
      expect(row).toMatchObject({ result: "pending", id: expect.any(String) });
      expect(await processSubscriptionChange(row.id)).toBe(target === "cancel" ? "scheduled" : "resumed");
      return row.id;
    };
    const id = await change("cancel", null);
    expect(await stripe.subscriptions.retrieve(f.sub)).toMatchObject({ status: "active", cancel_at_period_end: true });
    const scheduled = await billingStatus(f);
    expect(scheduled.status).toBe("canceling");
    expect(Date.parse(scheduled.cancel_at)).toBe(f.periodEnd * 1000);
    await change("resume", id);
    expect(await stripe.subscriptions.retrieve(f.sub)).toMatchObject({ status: "active", cancel_at_period_end: false, cancel_at: null });
    expect(await billingStatus(f)).toMatchObject({ status: "active" });
    expect((await stripe.invoices.list({ subscription: f.sub, limit: 2 })).data.map(i => i.id)).toEqual([f.firstInvoice]);
  }, STEP_MS);

  it("renewal: a paid cycle invoice keeps the studio active, moves the period end and joins billing history", async () => {
    const f = await purchase();
    await advance(f.clock, f.periodEnd + 2 * HOUR);
    const invoice = await cycleInvoice(f.sub);
    expect(invoice.status).toBe("paid");
    const event = await eventFor("invoice.paid", invoice.id);
    expect(await deliver(event)).toBe(200);
    expect(await deliver(event)).toBe(200);

    const rows = await renewalRow(invoice.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attempt_id: f.attempt, paid: true, failed_at: null, former_subscription: null });
    expect(rows[0].settled_at).not.toBeNull();
    expect(await notices(invoice.id)).toEqual(["receipt"]);
    expect(await billingStatus(f)).toMatchObject({ status: "active", overdue: false, deadline: null, plan: "solo" });

    const client = createBillingStripeClient(process.env);
    const profile = await client.billingProfile(f.customer, f.sub);
    expect(profile.renews).toBe(invoice.lines.data[0].period.end);
    expect(profile.renews).toBeGreaterThan(f.periodEnd);
    const history = await client.billingInvoices(f.customer, f.sub);
    expect(history.rows.find((r) => r.id === invoice.id)).toMatchObject({ status: "paid", total: 4900, payable: false });
  }, STEP_MS);

  it("card change: the renewal charges the new default card, Hone records it paid, and billing history lists both invoices", async () => {
    const f = await purchase();
    // What the billing portal's "update payment method" does: attach the card and make it the customer's invoice default.
    const card = await setDefaultCard(f.customer, "pm_card_mastercard");
    const client = createBillingStripeClient(process.env);
    expect((await client.billingProfile(f.customer, f.sub)).card).toMatchObject({ brand: "mastercard", last4: "4444" });

    await advance(f.clock, f.periodEnd + 2 * HOUR);
    const invoice = await cycleInvoice(f.sub);
    expect(invoice.status).toBe("paid");
    const payments = await stripe.invoicePayments.list({ invoice: invoice.id, status: "paid" });
    expect(payments.data).toHaveLength(1);
    const intent = await stripe.paymentIntents.retrieve(payments.data[0].payment.payment_intent as string, { expand: ["latest_charge"] });
    expect(intent.payment_method).toBe(card);
    expect((intent.latest_charge as Stripe.Charge).payment_method_details?.card).toMatchObject({ brand: "mastercard", last4: "4444" });

    expect(await deliver(await eventFor("invoice.paid", invoice.id))).toBe(200);
    const [row] = await renewalRow(invoice.id);
    expect(row).toMatchObject({ attempt_id: f.attempt, paid: true, failed_at: null, former_subscription: null });
    expect(row.settled_at).not.toBeNull();
    expect(await notices(invoice.id)).toEqual(["receipt"]);
    expect(await billingStatus(f)).toMatchObject({ status: "active", overdue: false, deadline: null, plan: "solo" });

    // Hone's own billing-history read: newest first, both invoices paid at the Solo price, nothing left to pay.
    const history = await client.billingInvoices(f.customer, f.sub);
    expect(history.next).toBeNull();
    expect(history.rows.map((r) => ({ id: r.id, status: r.status, total: r.total, currency: r.currency, payable: r.payable }))).toEqual([
      { id: invoice.id, status: "paid", total: 4900, currency: invoice.currency, payable: false },
      { id: f.firstInvoice, status: "paid", total: 4900, currency: invoice.currency, payable: false },
    ]);
    expect(history.rows[0].date).toBeGreaterThan(history.rows[1].date);
  }, STEP_MS);

  it("failed renewal: grace with a 168-hour deadline and an owner warning, then pause, then recovery", async () => {
    const f = await purchase();
    await setDefaultCard(f.customer, "pm_card_chargeCustomerFail");
    await advance(f.clock, f.periodEnd + 2 * HOUR);
    const invoice = await cycleInvoice(f.sub);
    expect(invoice.status).toBe("open");
    const failed = await eventFor("invoice.payment_failed", invoice.id);
    const clockNow = (await stripe.testHelpers.testClocks.retrieve(f.clock)).frozen_time;
    console.log(JSON.stringify({ step: "payment_failed", event_created: failed.created, clock_frozen_time: clockNow }));
    expect(await deliver(failed)).toBe(200);
    expect((await stripe.subscriptions.retrieve(f.sub)).status).toBe("past_due");

    const failedAt = failed.created * 1000;
    const deadline = failedAt + 168 * HOUR * 1000;
    const [row] = await renewalRow(invoice.id);
    expect(row).toMatchObject({ attempt_id: f.attempt, paid: false, settled_at: null, former_subscription: null });
    expect(row.failed_at.getTime()).toBe(failedAt);
    expect(await notices(invoice.id)).toEqual(["paused", "warning"]);
    const due = await dueNotices(invoice.id);
    expect(due).toHaveLength(1);
    expect(due[0].kind).toBe("warning");
    expect(due[0].deadline.getTime()).toBe(deadline);
    const status = await billingStatus(f);
    expect(status).toMatchObject({ status: "past_due", overdue: true });
    expect(Date.parse(status.deadline)).toBe(deadline);

    // Stripe's own retries: advance the clock four days and deliver every further failure. The first failure keeps the deadline.
    await advance(f.clock, clockNow + 4 * 24 * HOUR);
    const retries = (await stripe.events.list({ type: "invoice.payment_failed", limit: 100 })).data
      .filter((e) => (e.data.object as { id?: string }).id === invoice.id && e.id !== failed.id);
    console.log(JSON.stringify({ step: "retries", count: retries.length, attempts: (await stripe.invoices.retrieve(invoice.id)).attempt_count }));
    for (const e of retries) expect(await deliver(e)).toBe(200);
    expect((await renewalRow(invoice.id))[0].failed_at.getTime()).toBe(failedAt);
    expect(Date.parse((await billingStatus(f)).deadline)).toBe(deadline);

    // Hone's pause is decided by the database clock (now() >= failed_at + 168 h), and failed_at is the event's created
    // time, which Stripe stamps in wall time even on a test clock. Advancing the test clock cannot reach it, so shift this one invoice's failure eight days back in the DB to show the paused and locked state.
    const client = randomUUID();
    await adminQuery("insert into public.clients(id,studio_id,name) values($1,$2,'Clock client')", [client, f.studio]);
    const book = () => adminQuery(
      "insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes) " +
      "values ($1,$2,$3,now()+interval '1 day',now()+interval '1 day 15 min',15)",
      [f.studio, client, f.owner],
    );
    await adminQuery(
      "update public.hone_renewal_invoices set failed_at=now()-interval '8 days' where invoice_id=$1", [invoice.id],
    );
    expect(await billingStatus(f)).toMatchObject({ status: "paused", overdue: true });
    expect((await dueNotices(invoice.id)).map((n) => n.kind)).toEqual(["paused"]);
    await expect(book()).rejects.toThrow(/subscription_payment_required/);

    // Recovery: a good card, the open invoice paid, and the resulting invoice.paid delivered.
    await setDefaultCard(f.customer, "pm_card_visa");
    const paid = await stripe.invoices.pay(invoice.id);
    expect(paid.status).toBe("paid");
    expect(await deliver(await eventFor("invoice.paid", invoice.id))).toBe(200);
    const [after] = await renewalRow(invoice.id);
    expect(after).toMatchObject({ paid: true });
    expect(after.settled_at).not.toBeNull();
    expect(await billingStatus(f)).toMatchObject({ status: "active", overdue: false, deadline: null });
    expect(await notices(invoice.id)).toEqual(["paused", "receipt", "warning"]);
    expect((await dueNotices(invoice.id)).map((n) => n.kind)).toEqual(["receipt"]);
    await expect(book()).resolves.toBeDefined();
    expect((await stripe.subscriptions.retrieve(f.sub)).status).toBe("active");
  }, 2 * STEP_MS);
});
