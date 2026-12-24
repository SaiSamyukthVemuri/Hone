import { randomBytes, randomUUID } from "node:crypto";
import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { verifyAuthUser, adminQuery, closePool, userQuery } from "./helpers/harness";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import type { BillingSubscription } from "@/lib/subscriptions/billing-client";
import { ENV_ON, SOLO_PRICE, subscription } from "../lib/subscriptions/helpers/fake-billing-client";

// The real billing webhook route against the local stack, with Stripe replaced by an in-memory world: events are
// signed with this run's own secret and verified by the real client, and only the Stripe reads are fake. No network.
type Invoice = {
  id: string; live: boolean; subscription: string | null; customer: string | null; reason: string; status: string;
  currency: string; total: number; amountPaid: number; collected: number; price: string | null;
};
const world = vi.hoisted(() => ({
  subs: new Map<string, unknown>(),
  invoices: new Map<string, unknown>(),
  changedAt: 0,
}));
vi.mock("@/lib/subscriptions/billing-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/subscriptions/billing-client")>();
  const missing = (id: string) =>
    new Stripe.errors.StripeInvalidRequestError({
      type: "invalid_request_error", code: "resource_missing", message: "No such object: '" + id + "'", statusCode: 404,
    } as ConstructorParameters<typeof Stripe.errors.StripeInvalidRequestError>[0]);
  return {
    ...actual,
    createBillingStripeClient: (env: Readonly<Record<string, string | undefined>>) => {
      const real = actual.createBillingStripeClient(env);
      return {
        ...real,
        retrieveSubscription: async (id: string) => {
          if (!world.subs.has(id)) throw missing(id);
          return structuredClone(world.subs.get(id));
        },
        readInvoice: async (id: string) => {
          if (!world.invoices.has(id)) throw missing(id);
          return structuredClone(world.invoices.get(id));
        },
        applyCancelSchedule: async (change: { subscription: string; target: "cancel" | "resume" }) => {
          const sub = world.subs.get(change.subscription) as BillingSubscription;
          sub.cancel_at = change.target === "cancel" ? Math.floor(Date.now() / 1000) + 20 * DAY : null;
          world.changedAt = Math.floor(Date.now() / 1000);
          return { outcome: change.target === "cancel" ? "scheduled" : "resumed", cancelAt: sub.cancel_at };
        },
      };
    },
  };
});

const DAY = 86_400;
// Stripe ids have no hyphens; an id with them is not recognised as safe and is redacted from a stored alert.
const stripeId = (prefix: string) => `${prefix}_${randomUUID().replaceAll("-", "")}`;
const savedEnv: Record<string, string | undefined> = {};
let POST: (request: Request) => Promise<Response>;

function invoiceFor(sub: BillingSubscription, over: Partial<Invoice> = {}): Invoice {
  return {
    id: stripeId("in"), live: false, subscription: sub.id, customer: sub.customer, reason: "subscription_cycle",
    status: "paid", currency: "usd", total: 4900, amountPaid: 4900, collected: 4900, price: SOLO_PRICE, ...over,
  };
}

async function deliver(type: string, objectId: string, opts: { subscription?: string; created?: number; id?: string } = {}) {
  const id = opts.id ?? "evt_" + randomUUID();
  const object = type.startsWith("invoice.")
    ? { id: objectId, parent: { subscription_details: { subscription: opts.subscription } } }
    : { id: objectId };
  const payload = JSON.stringify({
    id, type, created: opts.created ?? Math.floor(Date.now() / 1000), livemode: false, data: { object },
  });
  const signature = new Stripe("sk_test_fixture").webhooks.generateTestHeaderString({
    payload, secret: process.env.HONE_BILLING_WEBHOOK_SECRET as string,
  });
  const response = await POST(new Request("http://localhost/api/billing/webhook", {
    method: "POST", body: payload, headers: { "content-type": "application/json", "stripe-signature": signature },
  }));
  return { status: response.status, id };
}

// A buyer whose first invoice is paid at Stripe and not yet delivered to Hone.
async function buyer() {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  const attempt = (await adminQuery(
    "select public.claim_hone_signup($1,'solo','Fixture studio','Fixture owner','US') as a", [user],
  )).rows[0].a.id as string;
  const sub = subscription({
    id: stripeId("sub"), customer: stripeId("cus"),
    metadata: { hone_attempt_id: attempt, hone_user_id: user, hone_plan: "solo" },
  });
  world.subs.set(sub.id, sub);
  const first = invoiceFor(sub, { reason: "subscription_create" });
  world.invoices.set(first.id, first);
  return { user, attempt, sub, first };
}

// A paid studio: the first invoice delivered through the route provisions it.
async function paidStudio() {
  const { user, attempt, sub, first } = await buyer();
  expect((await deliver("invoice.paid", first.id, { subscription: sub.id })).status).toBe(200);
  const row = (await adminQuery(
    "select a.studio_id,p.id as owner from public.hone_signup_attempts a join public.practitioners p " +
    "on p.studio_id=a.studio_id and p.user_id=a.user_id and p.role='owner' and p.active where a.id=$1 and a.state='paid'",
    [attempt],
  )).rows[0];
  const client = randomUUID();
  await adminQuery("insert into public.clients(id,studio_id,name) values($1,$2,'Fixture client')", [client, row.studio_id]);
  return {
    user, attempt, sub, studio: row.studio_id as string,
    book: () => adminQuery(
      "insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes) " +
      "values ($1,$2,$3,now()+interval '1 day',now()+interval '1 day 15 min',15)",
      [row.studio_id, client, row.owner],
    ),
    status: async () =>
      (await userQuery(user, "select public.my_hone_billing_status($1) as s", [row.studio_id])).rows[0].s,
    canceledAt: async () =>
      (await adminQuery("select canceled_at from public.hone_signup_attempts where id=$1", [attempt])).rows[0].canceled_at,
    notices: async () =>
      (await adminQuery("select kind from public.hone_subscription_notices where attempt_id=$1 and kind<>'receipt' order by kind", [attempt]))
        .rows.map((r) => r.kind),
    due: async () =>
      (await adminQuery("select kind from public.hone_due_subscription_notices where studio_id=$1 and kind<>'receipt' order by kind", [row.studio_id]))
        .rows.map((r) => r.kind),
  };
}

async function failRenewal(f: Awaited<ReturnType<typeof paidStudio>>, ago: number) {
  f.sub.status = "past_due";
  const invoice = invoiceFor(f.sub, { status: "open", amountPaid: 0, collected: 0 });
  world.invoices.set(invoice.id, invoice);
  const created = Math.floor(Date.now() / 1000) - ago;
  expect((await deliver("invoice.payment_failed", invoice.id, { subscription: f.sub.id, created })).status).toBe(200);
  return { invoice, created };
}

const ledger = async (ids: string[]) =>
  Number((await adminQuery("select count(*) from public.hone_billing_events where id = any($1)", [ids])).rows[0].count);

describe("billing webhook: unknown customers, held purchases and cancellation", () => {
  beforeAll(async () => {
    const env = {
      ...ENV_ON,
      NEXT_PUBLIC_SUPABASE_URL: E2E_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: E2E_SERVICE_ROLE_KEY,
      HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_fixture",
      HONE_BILLING_WEBHOOK_SECRET: "whsec_db" + randomBytes(24).toString("hex"),
      HONE_BILLING_ACCOUNT_ID: undefined,
      NEXT_PUBLIC_APP_ORIGIN: "http://localhost:3000",
      HONE_E2E_FAKE_RESEND: "1",
      RESEND_API_KEY: undefined,
    };
    for (const [name, value] of Object.entries(env)) {
      savedEnv[name] = process.env[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    ({ POST } = await import("@/app/api/billing/webhook/route"));
  });

  afterAll(async () => {
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await closePool();
  });

  it.each([
    ["a purchase Hone never made", () => ({ hone_attempt_id: randomUUID(), hone_user_id: randomUUID(), hone_plan: "solo" })],
    ["no Hone metadata at all", () => ({})],
  ])("an event for a customer Hone does not know (%s) is a 2xx no-op that leaves no ledger row", async (_, metadata) => {
    const sub = subscription({ id: "sub_" + randomUUID(), customer: "cus_" + randomUUID(), metadata: metadata() });
    world.subs.set(sub.id, sub);
    const paid = invoiceFor(sub);
    const failed = invoiceFor(sub, { status: "open", amountPaid: 0, collected: 0 });
    world.invoices.set(paid.id, paid);
    world.invoices.set(failed.id, failed);
    const ids: string[] = [];
    for (let round = 0; round < 2; round++) {
      for (const [type, object] of [
        ["invoice.paid", paid.id], ["invoice.payment_failed", failed.id], ["customer.subscription.updated", sub.id],
      ] as const) {
        const r = await deliver(type, object, { subscription: sub.id });
        expect(r.status, type).toBe(200);
        ids.push(r.id);
      }
      world.subs.set(sub.id, { ...sub, status: "canceled" });
      const r = await deliver("customer.subscription.deleted", sub.id);
      expect(r.status, "customer.subscription.deleted").toBe(200);
      ids.push(r.id);
      world.subs.set(sub.id, sub);
    }
    expect(await ledger(ids)).toBe(0);
    expect((await adminQuery("select count(*) from public.hone_renewal_invoices where invoice_id = any($1)",
      [[paid.id, failed.id]])).rows[0].count).toBe("0");
    expect((await adminQuery("select count(*) from public.hone_signup_attempts where subscription_id=$1 or customer_id=$2",
      [sub.id, sub.customer])).rows[0].count).toBe("0");
  });

  it("an event whose subscription or invoice no longer exists at Stripe is a 2xx no-op, not a retried 503", async () => {
    const sub = "sub_" + randomUUID();
    const ids = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [type, object] of [
      ["invoice.paid", "in_" + randomUUID()], ["invoice.payment_failed", "in_" + randomUUID()],
      ["customer.subscription.updated", sub], ["customer.subscription.deleted", sub],
    ] as const) {
      const r = await deliver(type, object, { subscription: sub });
      expect(r.status, type).toBe(200);
      ids.push(r.id);
    }
    expect(await ledger(ids)).toBe(0);
    const logged = errors.mock.calls.map(([line]) => JSON.parse(String(line)) as { event: string; detail: { code: string } });
    errors.mockRestore();
    expect(logged.filter((l) => l.event === "billing_webhook_object_missing")).toHaveLength(4);
    expect(logged.every((l) => l.detail.code === "resource_missing")).toBe(true);
  });

  it.each([
    ["in grace", DAY, "past_due"],
    ["paused", 8 * DAY, "paused"],
  ] as const)("Stripe cancels after unpaid retries while %s: the studio is canceled once, and no overdue notice stays due",
    async (_, ago, before) => {
      const f = await paidStudio();
      await failRenewal(f, ago);
      expect(await f.status()).toMatchObject({ status: before, overdue: true });
      expect(await f.due()).toEqual([before === "paused" ? "paused" : "warning"]);

      f.sub.status = "canceled";
      const deleted = await deliver("customer.subscription.deleted", f.sub.id);
      expect(deleted.status).toBe(200);
      const canceledAt = await f.canceledAt();
      expect(canceledAt).not.toBeNull();
      expect(await f.status()).toMatchObject({ status: "canceled" });
      expect(await f.due()).toEqual([]);
      expect(await f.notices()).toEqual(["paused", "warning"]);
      await expect(f.book()).rejects.toThrow(/subscription_canceled/);

      // The same event again, and a second deleted event: one state change, no new notice.
      expect((await deliver("customer.subscription.deleted", f.sub.id, { id: deleted.id })).status).toBe(200);
      expect((await deliver("customer.subscription.deleted", f.sub.id)).status).toBe(200);
      expect(await f.canceledAt()).toEqual(canceledAt);
      expect(await f.notices()).toEqual(["paused", "warning"]);
      expect(await f.due()).toEqual([]);
    });

  it("a deleted event that arrives before the failed invoice event leaves the studio canceled with nothing overdue due", async () => {
    const f = await paidStudio();
    f.sub.status = "canceled";
    expect((await deliver("customer.subscription.deleted", f.sub.id)).status).toBe(200);
    const canceledAt = await f.canceledAt();
    expect(canceledAt).not.toBeNull();

    const { invoice } = await failRenewal(f, DAY);
    const rows = (await adminQuery("select paid,failed_at from public.hone_renewal_invoices where invoice_id=$1", [invoice.id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].paid).toBe(false);
    expect(await f.canceledAt()).toEqual(canceledAt);
    expect(await f.status()).toMatchObject({ status: "canceled" });
    expect(await f.due()).toEqual([]);
    await expect(f.book()).rejects.toThrow(/subscription_canceled/);
  });

  it("a held purchase whose alert cannot be stored answers 503, and redelivery stores exactly one alert", async () => {
    const f = await buyer();
    const studio = randomUUID();
    await adminQuery("insert into public.studios(id,name,owner_email,slug) values($1,'Other studio',$2,$3)",
      [studio, "other-" + studio + "@example.test", "s-" + studio]);
    await adminQuery("insert into public.pending_invitations(studio_id,email,role,operator_origin) values($1,$2,'practitioner',true)",
      [studio, f.user + "@example.test"]);
    const alerts = async () => (await adminQuery(
      "select event,severity,stripe_event_id,safe_details from public.ops_alerts where safe_details->>'attempt_id'=$1", [f.attempt])).rows;
    const attempt = async () => (await adminQuery(
      "select state,studio_id,held_at,held_reason from public.hone_signup_attempts where id=$1", [f.attempt])).rows[0];

    // The database refuses this purchase's alert only, so nothing else that writes an alert is affected.
    const blocker = "test_refuse_alert_" + f.attempt.replaceAll("-", "");
    await adminQuery(`create function public.${blocker}() returns trigger language plpgsql as $$
      begin raise exception 'alert store unavailable'; end $$`);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let first: Awaited<ReturnType<typeof deliver>>;
    try {
      await adminQuery(`create trigger ${blocker} before insert on public.ops_alerts for each row
        when (new.safe_details->>'attempt_id' = '${f.attempt}') execute function public.${blocker}()`);
      first = await deliver("invoice.paid", f.first.id, { subscription: f.sub.id });
      expect(first.status).toBe(503);
      expect(await alerts()).toEqual([]);
      expect(await ledger([first.id])).toBe(1);
      const held = await attempt();
      expect(held).toMatchObject({ state: "open", studio_id: null, held_reason: "owner_works_elsewhere" });
      expect(held.held_at).not.toBeNull();

      // Still refused: Stripe is told to keep trying.
      expect((await deliver("invoice.paid", f.first.id, { subscription: f.sub.id, id: first.id })).status).toBe(503);
      expect(await alerts()).toEqual([]);
    } finally {
      await adminQuery(`drop trigger if exists ${blocker} on public.ops_alerts`);
      await adminQuery(`drop function public.${blocker}()`);
      errors.mockRestore();
    }

    const before = await attempt();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const id of [first.id, first.id, "evt_" + randomUUID()])
      expect((await deliver("invoice.paid", f.first.id, { subscription: f.sub.id, id })).status).toBe(200);
    quiet.mockRestore();
    expect(await alerts()).toEqual([{
      event: "paid_signup_held_for_operator", severity: "critical", stripe_event_id: first.id,
      safe_details: { attempt_id: f.attempt, subscription_id: f.sub.id, invoice_id: f.first.id },
    }]);
    expect(await attempt()).toEqual(before);
  });

  it("Stripe's echo of the owner's own cancel and undo is recorded and never logged as a mismatch", async () => {
    const f = await paidStudio();
    const { processSubscriptionChange } = await import("@/lib/subscriptions/subscription-change");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const unmatched = () => errors.mock.calls.filter(([line]) => String(line).includes("billing_cancel_schedule_unmatched")).length;
    for (const [target, outcome] of [["cancel", "scheduled"], ["resume", "resumed"]] as const) {
      const request = (await userQuery(f.user, "select public.request_hone_subscription_change($1,$2,$3,null) as d",
        [f.studio, target, (await f.status()).change_id])).rows[0].d;
      expect(request.result, target).toBe("pending");
      expect(await processSubscriptionChange(request.id), target).toBe(outcome);
      expect((await deliver("customer.subscription.updated", f.sub.id, { created: world.changedAt })).status, target).toBe(200);
      expect(unmatched(), target).toBe(0);
      const held = (await f.status()).cancel_at;
      expect(held === null ? null : Date.parse(held) / 1000, target).toBe(f.sub.cancel_at);
    }

    // CONTROL: an older event that disagrees is still refused and still logged.
    f.sub.cancel_at = world.changedAt + DAY;
    expect((await deliver("customer.subscription.updated", f.sub.id, { created: world.changedAt - 60 })).status).toBe(200);
    expect(unmatched()).toBe(1);
    expect((await f.status()).cancel_at).toBeNull();
    errors.mockRestore();
  });
});
