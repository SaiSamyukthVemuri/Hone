import { randomBytes, randomUUID } from "node:crypto";
import type Stripe from "stripe";
import { openStripeTestClient } from "../../scripts/lib/stripe-test-client.mjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { verifyAuthUser, adminQuery, closePool, userQuery } from "./helpers/harness";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { BILLING_STRIPE_API_VERSION } from "@/lib/subscriptions/billing-client";

// Stripe cancels a subscription after its payment retries fail, on a REAL Stripe test clock, and Hone owes the owner one
// payment_canceled email. Every event Stripe produced for the customer is read back from the Events API, signed with this
// run's own secret and POSTed in order to the real billing webhook route against the local stack; then the real
// subscription-emails cron route runs twice with the mail provider replaced by an in-memory recorder (no send leaves).
// Armed only by HONE_DB_STRIPE_TEST_CLOCK=1 with a sk_test_ key and the sandbox price ids; every ordinary run skips.
const ARMED = process.env.HONE_DB_STRIPE_TEST_CLOCK === "1";
const KEY = process.env.HONE_BILLING_STRIPE_SECRET_KEY ?? "";
if (ARMED && !KEY.startsWith("sk_test_")) {
  throw new Error("refusing: the test-clock run needs a Stripe test key (sk_test_) in HONE_BILLING_STRIPE_SECRET_KEY");
}

const mail = vi.hoisted(() => ({ sends: [] as Array<{ to: unknown; subject: unknown; key: string | undefined }> }));
vi.mock("@/lib/email/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email/client")>();
  return {
    ...actual,
    resend: null,
    getResendTransport: () => ({
      emails: {
        send: async (payload: { to: unknown; subject: unknown }, options?: { idempotencyKey?: string }) => {
          mail.sends.push({ to: payload.to, subject: payload.subject, key: options?.idempotencyKey });
          return { data: { id: "fake_" + randomUUID() }, error: null };
        },
      },
    }),
  };
});

const DAY = 86_400;
const stripe = openStripeTestClient(KEY || "sk_test_unarmed", { apiVersion: BILLING_STRIPE_API_VERSION });
const clocks: string[] = [];
const savedEnv: Record<string, string | undefined> = {};
let webhook: (request: Request) => Promise<Response>;
let cron: (request: Request) => Promise<Response>;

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

async function deliver(event: Stripe.Event) {
  const payload = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({
    payload, secret: process.env.HONE_BILLING_WEBHOOK_SECRET as string,
  });
  const response = await webhook(new Request("http://localhost/api/billing/webhook", {
    method: "POST", body: payload, headers: { "content-type": "application/json", "stripe-signature": signature },
  }));
  return response.status;
}

// Every event for this customer since the run began, oldest first.
async function customerEvents(customer: string, since: number) {
  const out: Stripe.Event[] = [];
  for await (const e of stripe.events.list({ created: { gte: since }, limit: 100 })) {
    const object = e.data.object as { id?: string; customer?: string | { id: string } | null };
    const owner = typeof object.customer === "string" ? object.customer : object.customer?.id ?? object.id;
    if (owner === customer) out.push(e);
  }
  return out.reverse();
}

const runCron = async () =>
  (await cron(new Request("http://localhost/api/cron/subscription-emails", {
    headers: { authorization: "Bearer " + process.env.CRON_SECRET },
  }))).json();

describe.skipIf(!ARMED)("Stripe cancels after failed payment retries (real test clock)", () => {
  beforeAll(async () => {
    const env = {
      NEXT_PUBLIC_SUPABASE_URL: E2E_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: E2E_SERVICE_ROLE_KEY,
      HONE_SELF_SERVE_CHECKOUT_ENABLED: "true",
      HONE_BILLING_WEBHOOK_SECRET: "whsec_db" + randomBytes(24).toString("hex"),
      CRON_SECRET: randomBytes(24).toString("hex"),
      NEXT_PUBLIC_APP_ORIGIN: "http://localhost:3000",
      HONE_BILLING_TEST_RECIPIENT: undefined as string | undefined,
      HONE_BILLING_TEST_RECIPIENT_ALLOWLIST: undefined,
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
    ({ POST: webhook } = await import("@/app/api/billing/webhook/route"));
    ({ GET: cron } = await import("@/app/api/cron/subscription-emails/route"));
  });

  afterAll(async () => {
    await Promise.allSettled(clocks.map((id) => stripe.testHelpers.testClocks.del(id)));
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await closePool();
  });

  it("one payment_canceled notice and one email for Stripe's own cancellation", async () => {
    const since = Math.floor(Date.now() / 1000) - 5;
    const user = randomUUID();
    const email = user + "@example.test";
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
    await verifyAuthUser(user);
    const attempt = (await adminQuery(
      "select public.claim_hone_signup($1,'solo','Cancel clock studio','Cancel clock owner','US') as a", [user],
    )).rows[0].a.id as string;
    const clock = await stripe.testHelpers.testClocks.create({ frozen_time: since + 5, name: "hone-db-test" });
    clocks.push(clock.id);
    const customer = await stripe.customers.create({ test_clock: clock.id, email });
    const good = await stripe.paymentMethods.attach("pm_card_visa", { customer: customer.id });
    await stripe.customers.update(customer.id, { invoice_settings: { default_payment_method: good.id } });
    const sub = await stripe.subscriptions.create({
      customer: customer.id,
      items: [{ price: process.env.HONE_STRIPE_PRICE_SOLO as string }],
      metadata: { hone_attempt_id: attempt, hone_user_id: user, hone_plan: "solo" },
    });
    const failing = await stripe.paymentMethods.attach("pm_card_chargeCustomerFail", { customer: customer.id });
    await stripe.customers.update(customer.id, { invoice_settings: { default_payment_method: failing.id } });

    // Through the renewal and every retry, a week at a time, until Stripe ends the subscription (or six weeks pass).
    let now = clock.frozen_time;
    const periodEnd = sub.items.data[0].current_period_end;
    await advance(clock.id, (now = periodEnd + 2 * 3600));
    let final = await stripe.subscriptions.retrieve(sub.id);
    for (let week = 0; week < 6 && final.status !== "canceled"; week++) {
      await advance(clock.id, (now += 7 * DAY));
      final = await stripe.subscriptions.retrieve(sub.id);
      console.log(JSON.stringify({ step: "advance", days_past_period_end: Math.round((now - periodEnd) / DAY), status: final.status }));
    }
    console.log(JSON.stringify({ step: "final", status: final.status, cancellation_details: final.cancellation_details }));
    expect(final.status).toBe("canceled");

    const events = await until("customer.subscription.deleted", async () => {
      const list = await customerEvents(customer.id, since);
      return list.some((e) => e.type === "customer.subscription.deleted") ? list : null;
    });
    const deleted = events.filter((e) => e.type === "customer.subscription.deleted");
    console.log(JSON.stringify({
      step: "events",
      order: events.map((e) => e.type),
      deleted: deleted.map((e) => ({ id: e.id, created: e.created, cancellation_details: (e.data.object as Stripe.Subscription).cancellation_details })),
    }));
    expect(deleted).toHaveLength(1);
    expect((deleted[0].data.object as Stripe.Subscription).cancellation_details?.reason).toBe("payment_failed");

    const statuses: Array<[string, string, number]> = [];
    for (const e of events) statuses.push([e.id, e.type, await deliver(e)]);
    expect(statuses.filter(([, , status]) => status !== 200)).toEqual([]);

    const paymentCanceled = async () =>
      (await adminQuery(
        "select id,sent_at from public.hone_subscription_notices where attempt_id=$1 and invoice_id=$2 and kind='payment_canceled'",
        [attempt, sub.id],
      )).rows;
    const studio = (await adminQuery("select studio_id,canceled_at from public.hone_signup_attempts where id=$1", [attempt])).rows[0];
    expect(studio.canceled_at).not.toBeNull();
    expect((await userQuery(user, "select public.my_hone_billing_status($1) as s", [studio.studio_id])).rows[0].s)
      .toMatchObject({ status: "canceled" });
    expect(await paymentCanceled()).toHaveLength(1);

    expect(await deliver(deleted[0])).toBe(200);
    expect(await deliver({ ...deleted[0], id: "evt_" + randomUUID() })).toBe(200);
    const [notice] = await paymentCanceled();
    expect(await paymentCanceled()).toHaveLength(1);
    expect((await adminQuery("select canceled_at from public.hone_signup_attempts where id=$1", [attempt])).rows[0].canceled_at)
      .toEqual(studio.canceled_at);

    process.env.HONE_BILLING_TEST_RECIPIENT = email;
    const key = "hone-subscription/" + notice.id;
    const sentFor = () => mail.sends.filter((s) => s.key === key);
    // Refusing an unlisted test inbox must leave this notice available for delivery.
    expect(await runCron()).toMatchObject({ enabled: false });
    expect(sentFor()).toHaveLength(0);
    expect((await paymentCanceled())[0].sent_at).toBeNull();

    process.env.HONE_BILLING_TEST_RECIPIENT_ALLOWLIST = email;
    const first = await runCron();
    expect(sentFor()).toHaveLength(1);
    expect(sentFor()[0]).toMatchObject({ to: email, subject: "[Test] Your Hone subscription was canceled" });
    expect((await paymentCanceled())[0].sent_at).not.toBeNull();
    const before = mail.sends.length;
    const second = await runCron();
    expect(mail.sends.length).toBe(before);
    console.log(JSON.stringify({
      step: "cron", first, second, payment_canceled_sends: sentFor().length, all_sends: mail.sends.map((s) => s.subject),
    }));
  }, 15 * 60_000);
});
