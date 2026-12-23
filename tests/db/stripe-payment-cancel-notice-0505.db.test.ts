import { randomBytes, randomUUID } from "node:crypto";
import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { verifyAuthUser, adminQuery, closePool, userQuery } from "./helpers/harness";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import type { BillingSubscription } from "@/lib/subscriptions/billing-client";
import { ENV_ON, SOLO_PRICE, subscription } from "../lib/subscriptions/helpers/fake-billing-client";

// 0505: when Stripe cancels a subscription after its payment retries are exhausted (cancellation_details.reason
// 'payment_failed'), the owner is owed exactly one 'payment_canceled' email. An owner's own cancellation is not.
// The real webhook and cron routes run against the local stack. Only the Stripe reads and the mail transport are fakes,
// so nothing reaches the network or a real inbox.
const world = vi.hoisted(() => ({ subs: new Map<string, unknown>(), invoices: new Map<string, unknown>() }));
const mail = vi.hoisted(() => ({
  send: vi.fn<(payload: unknown, options: unknown) => Promise<{ data: { id: string }; error: null }>>(
    async () => ({ data: { id: "email_" + Math.random().toString(36).slice(2) }, error: null }),
  ),
}));
vi.mock("@/lib/subscriptions/billing-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/subscriptions/billing-client")>();
  return {
    ...actual,
    createBillingStripeClient: (env: Readonly<Record<string, string | undefined>>) => ({
      ...actual.createBillingStripeClient(env),
      retrieveSubscription: async (id: string) => structuredClone(world.subs.get(id)),
      readInvoice: async (id: string) => structuredClone(world.invoices.get(id)),
      readNoticeInvoice: async () => {
        throw new Error("no invoice is read for a payment_canceled notice");
      },
    }),
  };
});
vi.mock("@/lib/email/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email/client")>();
  return { ...actual, getResendTransport: () => ({ emails: { send: mail.send } }) };
});

const savedEnv: Record<string, string | undefined> = {};
let POST: (request: Request) => Promise<Response>;
let GET: (request: Request) => Promise<Response>;

async function deliver(type: string, objectId: string, opts: { subscription?: string; id?: string; created?: number } = {}) {
  const id = opts.id ?? "evt_" + randomUUID();
  const object = type.startsWith("invoice.")
    ? { id: objectId, parent: { subscription_details: { subscription: opts.subscription } } }
    : { id: objectId };
  const payload = JSON.stringify({ id, type, created: opts.created ?? Math.floor(Date.now() / 1000), livemode: false, data: { object } });
  const signature = new Stripe("sk_test_fixture").webhooks.generateTestHeaderString({
    payload, secret: process.env.HONE_BILLING_WEBHOOK_SECRET as string,
  });
  const response = await POST(new Request("http://localhost/api/billing/webhook", {
    method: "POST", body: payload, headers: { "content-type": "application/json", "stripe-signature": signature },
  }));
  return { status: response.status, id };
}

function invoiceFor(sub: BillingSubscription, over: Record<string, unknown> = {}) {
  return {
    id: "in_" + randomUUID(), live: false, subscription: sub.id, customer: sub.customer, reason: "subscription_cycle",
    status: "paid", currency: "usd", total: 4900, amountPaid: 4900, collected: 4900, price: SOLO_PRICE, ...over,
  };
}

async function paidStudio() {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery(
    "select public.claim_hone_signup($1,'solo','Fixture studio','Fixture owner','US') as a", [user],
  )).rows[0].a.id as string;
  const sub = subscription({
    id: "sub_" + randomUUID(), customer: "cus_" + randomUUID(),
    metadata: { hone_attempt_id: attempt, hone_user_id: user, hone_plan: "solo" },
  });
  world.subs.set(sub.id, sub);
  const first = invoiceFor(sub, { reason: "subscription_create" });
  world.invoices.set(first.id, first);
  expect((await deliver("invoice.paid", first.id, { subscription: sub.id })).status).toBe(200);
  const studio = (await adminQuery("select studio_id from public.hone_signup_attempts where id=$1 and state='paid'", [attempt]))
    .rows[0].studio_id as string;
  // The first receipt is not this suite's subject: mark it sent so the worker only sees the cancellation notice.
  await adminQuery("update public.hone_subscription_notices set sent_at=now() where attempt_id=$1 and kind='receipt'", [attempt]);
  return {
    user, email, attempt, sub, studio,
    failRenewal: async () => {
      sub.status = "past_due";
      const invoice = invoiceFor(sub, { status: "open", amountPaid: 0, collected: 0 });
      world.invoices.set(invoice.id, invoice);
      expect((await deliver("invoice.payment_failed", invoice.id, { subscription: sub.id })).status).toBe(200);
    },
    cancelAtStripe: (reason: string | null) => {
      world.subs.set(sub.id, { ...sub, status: "canceled", cancellation_reason: reason });
      return deliver("customer.subscription.deleted", sub.id);
    },
    canceledAt: async () =>
      (await adminQuery("select canceled_at from public.hone_signup_attempts where id=$1", [attempt])).rows[0].canceled_at as Date | null,
    cancelNotices: async () =>
      (await adminQuery(
        "select id,invoice_id,sent_at from public.hone_subscription_notices where attempt_id=$1 and kind='payment_canceled'", [attempt],
      )).rows as { id: string; invoice_id: string; sent_at: Date | null }[],
    due: async () =>
      (await adminQuery("select kind,deadline from public.hone_due_subscription_notices where studio_id=$1", [studio]))
        .rows as { kind: string; deadline: Date }[],
  };
}

const runWorker = async (recipient: string) => {
  process.env.HONE_BILLING_TEST_RECIPIENT = recipient;
  const response = await GET(new Request("http://localhost/api/cron/subscription-emails", {
    headers: { authorization: "Bearer " + process.env.CRON_SECRET },
  }));
  return { status: response.status, body: await response.json() };
};
const subscriptionSends = (recipient: string) =>
  mail.send.mock.calls.filter(([payload, options]) =>
    (payload as { to: string }).to === recipient && String((options as { idempotencyKey: string }).idempotencyKey).startsWith("hone-subscription/"));

describe("0505: one owner email when Stripe cancels a subscription after failed payments", () => {
  beforeAll(async () => {
    const env = {
      ...ENV_ON,
      NEXT_PUBLIC_SUPABASE_URL: E2E_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: E2E_SERVICE_ROLE_KEY,
      HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_fixture",
      HONE_BILLING_WEBHOOK_SECRET: "whsec_db" + randomBytes(24).toString("hex"),
      HONE_BILLING_ACCOUNT_ID: undefined,
      HONE_BILLING_TEST_RECIPIENT: undefined,
      HONE_BILLING_TEST_RECIPIENT_ALLOWLIST: undefined,
      NEXT_PUBLIC_APP_ORIGIN: "http://localhost:3000",
      CRON_SECRET: "cron_db" + randomBytes(12).toString("hex"),
      RESEND_API_KEY: undefined,
    };
    for (const [name, value] of Object.entries(env)) {
      savedEnv[name] = process.env[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    ({ POST } = await import("@/app/api/billing/webhook/route"));
    ({ GET } = await import("@/app/api/cron/subscription-emails/route"));
  });

  afterAll(async () => {
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await closePool();
  });

  it("payment_failed: exactly one notice, keyed on the subscription, across a redelivery and a second deleted event", async () => {
    const f = await paidStudio();
    await f.failRenewal();
    const first = await f.cancelAtStripe("payment_failed");
    expect(first.status).toBe(200);
    const canceledAt = await f.canceledAt();
    expect(canceledAt).not.toBeNull();
    expect(await f.cancelNotices()).toEqual([expect.objectContaining({ invoice_id: f.sub.id, sent_at: null })]);
    expect(await f.due()).toEqual([{ kind: "payment_canceled", deadline: canceledAt }]);

    expect((await deliver("customer.subscription.deleted", f.sub.id, { id: first.id })).status).toBe(200);
    expect((await f.cancelAtStripe("payment_failed")).status).toBe(200);
    expect(await f.cancelNotices()).toHaveLength(1);
    expect(await f.canceledAt()).toEqual(canceledAt);
    expect(await f.due()).toEqual([{ kind: "payment_canceled", deadline: canceledAt }]);
  });

  it.each([
    ["an owner's own cancellation at the period end", "cancellation_requested"],
    ["a cancellation with no reason", null],
  ])("%s cancels the studio but owes no payment_canceled notice", async (_, reason) => {
    const f = await paidStudio();
    expect((await f.cancelAtStripe(reason)).status).toBe(200);
    expect(await f.canceledAt()).not.toBeNull();
    expect(await f.cancelNotices()).toEqual([]);
    expect(await f.due()).toEqual([]);
  });

  it("the worker sends it once with its own key, marks it sent, and sends nothing after a later deleted event", async () => {
    const f = await paidStudio();
    await f.failRenewal();
    await adminQuery("update public.hone_subscription_notices set sent_at=now() where attempt_id=$1 and kind='warning'", [f.attempt]);
    expect((await f.cancelAtStripe("payment_failed")).status).toBe(200);
    const [owed] = await f.cancelNotices();

    // An unlisted test address must leave the notice available for the authorized worker.
    const refused = await runWorker(f.email);
    expect(refused.status).toBe(200);
    expect(refused.body).toMatchObject({ enabled: false });
    expect(subscriptionSends(f.email)).toHaveLength(0);
    expect((await f.cancelNotices())[0].sent_at).toBeNull();

    process.env.HONE_BILLING_TEST_RECIPIENT_ALLOWLIST = f.email;
    const first = await runWorker(f.email);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ accepted: 1, failures: 0 });
    const sends = subscriptionSends(f.email);
    expect(sends).toHaveLength(1);
    const [payload, options] = sends[0] as [{ subject: string; text: string }, { idempotencyKey: string }];
    expect(options.idempotencyKey).toBe("hone-subscription/" + owed.id);
    expect(payload.subject).toBe("[Test] Your Hone subscription was canceled");
    expect(payload.text).toContain("because we couldn’t collect your subscription payment after several attempts.");
    expect(payload.text).toContain("open Settings → Subscription and choose Restart");
    expect((await f.cancelNotices())[0].sent_at).not.toBeNull();
    expect(await f.due()).toEqual([]);

    expect((await runWorker(f.email)).body).toMatchObject({ accepted: 0, failures: 0 });
    expect((await f.cancelAtStripe("payment_failed")).status).toBe(200);
    expect((await runWorker(f.email)).body).toMatchObject({ accepted: 0, failures: 0 });
    expect(subscriptionSends(f.email)).toHaveLength(1);
    expect(await f.cancelNotices()).toHaveLength(1);
  });

  it("only the service role can record a cancellation with its reason", async () => {
    const sig = "public.record_hone_subscription_ended(text,text,uuid,uuid,text)";
    const rows = (await adminQuery(
      `select r, has_function_privilege(r, '${sig}', 'execute') ok from unnest(array['anon','authenticated','service_role']) r`,
    )).rows.map((r) => [r.r, r.ok]);
    expect(rows).toEqual([["anon", false], ["authenticated", false], ["service_role", true]]);
    const acl = (await adminQuery(`select proacl::text[] acl from pg_proc where oid='${sig}'::regprocedure`)).rows[0].acl as string[];
    expect(acl.some((e) => e.startsWith("=X"))).toBe(false);
    const f = await paidStudio();
    await expect(userQuery(f.user, `select ${sig.replace(/\(.*/, "")}($1,$2,$3,$4,'payment_failed')`,
      [f.sub.id, f.sub.customer, f.attempt, f.user])).rejects.toThrow(/permission denied/);
  });
});
