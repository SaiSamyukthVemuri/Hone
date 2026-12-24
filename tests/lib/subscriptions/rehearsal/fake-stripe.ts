// A small Stripe that lives inside the test. The real billing client and the real Stripe SDK talk to it through the SDK's
// own HTTP client, so idempotency keys, request parameters and response parsing are the shipped ones. It has no network:
// a request it does not know fails the run. It keeps the money ledger the rehearsal counts.

import { randomUUID } from "node:crypto";

export const SOLO_PRICE = "price_rehearsalSolo";
export const STUDIO_PRICE = "price_rehearsalStudio";
const AMOUNTS: Record<string, number> = { [SOLO_PRICE]: 4900, [STUDIO_PRICE]: 9900 };
const MONTH = 30 * 86_400;

type Params = { [key: string]: Params | string | undefined };
type Metadata = Record<string, string>;

export type StripeEvent = { id: string; type: string; created: number; livemode: false; data: { object: Record<string, unknown> } };
export type Charge = { invoice: string; number: string; customer: string; amount: number; price: string; reason: string };

type Session = {
  id: string; status: "open" | "complete"; url: string; expires_at: number; created: number; price: string;
  customer: string | null; metadata: Metadata; subscription: string | null;
};
type Subscription = {
  id: string; status: "active" | "past_due" | "canceled"; customer: string; item: string; price: string;
  period: { start: number; end: number }; cancel_at_period_end: boolean; reason: string | null; metadata: Metadata;
};
type Invoice = {
  id: string; number: string; subscription: string; customer: string; reason: string; status: "open" | "paid";
  price: string; amount: number; created: number; paid_at: number | null; period: { start: number; end: number };
};

// Stripe ids carry no hyphens; an id with them is redacted from a stored alert.
const newId = (prefix: string) => prefix + "_" + randomUUID().replaceAll("-", "");
const nowSeconds = () => Math.floor(Date.now() / 1000);

function decode(form: string): Params {
  const out: Params = {};
  for (const [name, value] of new URLSearchParams(form)) {
    const path = name.replaceAll("]", "").split("[");
    let at = out;
    for (const key of path.slice(0, -1)) at = (at[key] ??= {}) as Params;
    at[path[path.length - 1]] = value;
  }
  return out;
}

class Refusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export class FakeStripe {
  readonly charges: Charge[] = [];
  /** Requests this Stripe could not answer. The app may swallow the error, so the run checks this list. */
  readonly problems: string[] = [];
  readonly sessions = new Map<string, Session>();
  readonly subscriptions = new Map<string, Subscription>();
  readonly invoices = new Map<string, Invoice>();
  private outbox: StripeEvent[] = [];
  private readonly answered = new Map<string, { request: string; body: unknown }>();

  /** Events Stripe has produced since the last call, oldest first. */
  takeEvents(): StripeEvent[] {
    const events = this.outbox;
    this.outbox = [];
    return events;
  }

  // ---- What the buyer and the calendar do ----

  /** The buyer pays an open Checkout page. A page already paid cannot be paid again. */
  payCheckout(url: string): void {
    const session = [...this.sessions.values()].find((s) => s.url === url);
    if (!session) throw new Error("the buyer was sent to a page Stripe never made: " + url);
    if (session.status === "complete") return;
    const start = nowSeconds();
    const sub: Subscription = {
      id: newId("sub"), status: "active", customer: session.customer ?? newId("cus"), item: newId("si"), price: session.price,
      period: { start, end: start + MONTH }, cancel_at_period_end: false, reason: null, metadata: { ...session.metadata },
    };
    this.subscriptions.set(sub.id, sub);
    Object.assign(session, { status: "complete", customer: sub.customer, subscription: sub.id });
    this.emit("checkout.session.completed", { id: session.id, mode: "subscription", subscription: sub.id });
    this.emitSubscription("created", sub);
    this.collect(this.bill(sub, "subscription_create"));
  }

  latestSubscription(): string {
    const id = [...this.subscriptions.keys()].at(-1);
    if (!id) throw new Error("nobody has paid yet");
    return id;
  }

  renew(id: string, card: "good" | "declined"): void {
    const sub = this.subscription(id);
    if (sub.status === "canceled") throw new Error("Stripe never renews a canceled subscription");
    sub.period = { start: sub.period.end, end: sub.period.end + MONTH };
    const invoice = this.bill(sub, "subscription_cycle");
    if (card === "good") this.collect(invoice);
    else this.decline(invoice);
    this.emitSubscription("updated", sub);
  }

  /** Stripe tries the oldest unpaid invoice once more. */
  retry(id: string, card: "good" | "declined"): void {
    const invoice = [...this.invoices.values()].find((i) => i.subscription === id && i.status === "open");
    if (!invoice) throw new Error("nothing is owed on " + id);
    if (card === "declined") return this.decline(invoice);
    this.collect(invoice);
    this.emitSubscription("updated", this.subscription(id));
  }

  /** The paid period runs out: a scheduled cancellation takes effect. */
  endPeriod(id: string): void {
    if (!this.subscription(id).cancel_at_period_end) throw new Error("no cancellation is scheduled on " + id);
    this.end(id, "cancellation_requested");
  }

  giveUp(id: string): void {
    this.end(id, "payment_failed");
  }

  // ---- What the Stripe SDK asks ----

  readonly fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body ? new TextDecoder().decode(new TextEncoder().encode(String(init.body))) : "";
    const key = new Headers(init.headers).get("idempotency-key");
    const request = method + " " + url.pathname + " " + body;
    const reply = (status: number, value: unknown) =>
      new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "request-id": newId("req") } });
    try {
      const before = method === "POST" && key ? this.answered.get(key) : undefined;
      if (before && before.request !== request) throw new Refusal(400, "idempotency_key_in_use", "Keys for idempotent requests can only be used with the same parameters.");
      if (before) return reply(200, before.body);
      const value = structuredClone(this.answer(method, url, decode(body)));
      if (method === "POST" && key) this.answered.set(key, { request, body: value });
      return reply(200, value);
    } catch (error) {
      if (!(error instanceof Refusal)) {
        this.problems.push(String(error));
        throw error;
      }
      return reply(error.status, { error: { type: "invalid_request_error", code: error.code, message: error.message } });
    }
  };

  private answer(method: string, url: URL, params: Params): unknown {
    const [, , kind, id] = url.pathname.split("/");
    if (url.hostname !== "api.stripe.com") throw new Error("the rehearsal has no network: " + url.hostname);
    if (method === "GET" && kind === "prices") return this.priceBody(id);
    if (method === "GET" && kind === "invoices" && id) return this.invoiceBody(id);
    if (kind === "subscriptions" && id) {
      if (method === "POST") this.update(this.subscription(id), params);
      return this.subscriptionBody(this.subscription(id));
    }
    if (url.pathname === "/v1/checkout/sessions" && method === "POST") return this.sessionBody(this.openSession(params));
    if (url.pathname === "/v1/checkout/sessions") {
      const customer = url.searchParams.get("customer");
      const data = [...this.sessions.values()].filter((s) => !customer || s.customer === customer).map((s) => this.sessionBody(s));
      return { object: "list", url: "/v1/checkout/sessions", has_more: false, data };
    }
    if (method === "GET" && url.pathname.startsWith("/v1/checkout/sessions/")) {
      const session = this.sessions.get(url.pathname.split("/")[4]);
      if (session) return this.sessionBody(session);
    }
    throw new Error("the fake Stripe has no answer for " + method + " " + url.pathname);
  }

  private openSession(params: Params): Session {
    const line = (params.line_items as Params)["0"] as Params;
    const session: Session = {
      id: newId("cs_test"), status: "open", url: "https://checkout.stripe.com/c/pay/" + randomUUID(), created: nowSeconds(),
      expires_at: Number(params.expires_at), price: String(line.price), customer: (params.customer as string) ?? null,
      metadata: (params.subscription_data as Params).metadata as Metadata, subscription: null,
    };
    if (session.expires_at < session.created + 30 * 60) throw new Refusal(400, "parameter_invalid", "expires_at must be at least 30 minutes away.");
    this.sessions.set(session.id, session);
    return session;
  }

  private update(sub: Subscription, params: Params): void {
    if (sub.status === "canceled") throw new Refusal(400, "resource_missing", "A canceled subscription cannot be updated.");
    const price = ((params.items as Params | undefined)?.["0"] as Params | undefined)?.price as string | undefined;
    const changed = price !== undefined && price !== sub.price;
    if (price !== undefined) sub.price = price;
    if (params.cancel_at_period_end !== undefined) sub.cancel_at_period_end = params.cancel_at_period_end === "true";
    Object.assign(sub.metadata, params.metadata ?? {});
    // As at Stripe: a price change bills the difference at once unless the caller says "none".
    if (changed && params.proration_behavior !== "none") this.collect(this.bill(sub, "subscription_update"));
    this.emitSubscription("updated", sub);
  }

  private subscription(id: string): Subscription {
    const sub = this.subscriptions.get(id);
    if (!sub) throw new Refusal(404, "resource_missing", "No such subscription: '" + id + "'");
    return sub;
  }

  private bill(sub: Subscription, reason: string): Invoice {
    const id = newId("in");
    const invoice: Invoice = {
      id, number: "R-" + id.slice(-10).toUpperCase(), subscription: sub.id, customer: sub.customer, reason, status: "open",
      price: sub.price, amount: AMOUNTS[sub.price], created: nowSeconds(), paid_at: null, period: { ...sub.period },
    };
    this.invoices.set(id, invoice);
    return invoice;
  }

  private collect(invoice: Invoice): void {
    invoice.status = "paid";
    invoice.paid_at = nowSeconds();
    this.charges.push({ invoice: invoice.id, number: invoice.number, customer: invoice.customer, amount: invoice.amount, price: invoice.price, reason: invoice.reason });
    const sub = this.subscription(invoice.subscription);
    if (sub.status === "past_due") sub.status = "active";
    this.emitInvoice("invoice.paid", invoice);
  }

  private decline(invoice: Invoice): void {
    this.subscription(invoice.subscription).status = "past_due";
    this.emitInvoice("invoice.payment_failed", invoice);
  }

  private end(id: string, reason: string): void {
    const sub = this.subscription(id);
    Object.assign(sub, { status: "canceled", reason, cancel_at_period_end: false });
    this.emitSubscription("deleted", sub);
  }

  private emit(type: string, object: Record<string, unknown>): void {
    this.outbox.push({ id: newId("evt"), type, created: nowSeconds(), livemode: false, data: { object: structuredClone(object) } });
  }

  private emitInvoice(type: string, invoice: Invoice): void {
    this.emit(type, this.invoiceBody(invoice.id));
  }

  private emitSubscription(change: "created" | "updated" | "deleted", sub: Subscription): void {
    this.emit("customer.subscription." + change, this.subscriptionBody(sub));
  }

  private priceBody(id: string): Record<string, unknown> {
    if (!(id in AMOUNTS)) throw new Refusal(404, "resource_missing", "No such price: '" + id + "'");
    return {
      id, object: "price", active: true, currency: "usd", unit_amount: AMOUNTS[id], type: "recurring", livemode: false,
      recurring: { interval: "month", interval_count: 1 }, currency_options: { usd: {} },
    };
  }

  private subscriptionBody(sub: Subscription): Record<string, unknown> {
    return {
      id: sub.id, object: "subscription", status: sub.status, customer: sub.customer, livemode: false,
      cancel_at_period_end: sub.cancel_at_period_end, cancel_at: sub.cancel_at_period_end ? sub.period.end : null,
      cancellation_details: { reason: sub.reason }, metadata: { ...sub.metadata }, pending_update: null, schedule: null,
      items: {
        object: "list", has_more: false,
        data: [{ id: sub.item, price: this.priceBody(sub.price), quantity: 1, current_period_end: sub.period.end }],
      },
    };
  }

  private invoiceBody(id: string): Record<string, unknown> {
    const invoice = this.invoices.get(id);
    if (!invoice) throw new Refusal(404, "resource_missing", "No such invoice: '" + id + "'");
    const paid = invoice.status === "paid";
    return {
      id, object: "invoice", livemode: false, number: invoice.number, customer: invoice.customer, billing_reason: invoice.reason,
      parent: { subscription_details: { subscription: invoice.subscription } }, status: invoice.status, created: invoice.created,
      currency: "usd", subtotal: invoice.amount, total: invoice.amount, total_taxes: [],
      amount_paid: paid ? invoice.amount : 0, amount_remaining: paid ? 0 : invoice.amount,
      status_transitions: { paid_at: invoice.paid_at }, hosted_invoice_url: "https://invoice.stripe.com/i/" + id,
      lines: { object: "list", has_more: false, data: [{ pricing: { price_details: { price: invoice.price } }, period: invoice.period }] },
      payments: { object: "list", has_more: false, data: paid ? [{ status: "paid", currency: "usd", amount_paid: invoice.amount, payment: { type: "payment_intent" } }] : [] },
    };
  }

  private sessionBody(session: Session): Record<string, unknown> {
    return {
      id: session.id, object: "checkout.session", mode: "subscription", status: session.status, created: session.created,
      url: session.status === "open" ? session.url : null, expires_at: session.expires_at, customer: session.customer,
      metadata: { ...session.metadata }, subscription: session.subscription,
    };
  }
}
