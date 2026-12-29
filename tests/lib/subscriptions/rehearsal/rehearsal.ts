// Walks one made-up owner through a scenario, using the shipped server actions, billing webhook route and email job.
// Only three things are fake: Stripe's servers (fake-stripe.ts), the mail provider (the mailbox below), and who is signed
// in. The store is either the real local database (tests/db) or memory-store.ts.

import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import net from "node:net";
import { expect, vi } from "vitest";
import { formatBillingDate } from "@/lib/subscriptions/billing-deadline";
import { chargeConsentValue, planChangeConsentValue } from "@/lib/subscriptions/charge-consent";
import { FakeStripe, SOLO_PRICE, STUDIO_PRICE, taxOn, type StripeEvent, type TaxPlace } from "./fake-stripe";
import { OWNER_STEPS, type Delivery, type OwnerEmail, type Plan, type Scenario, type Status, type Step } from "./scenarios";

export type Owner = { id: string; email: string };
type Reply = { data: unknown; error: unknown };
export type SignedInClient = {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<Reply>;
  /** The one table the checkout gate reads as the signed-in person: their own active receptionist seats. */
  receptionistSeats(): Promise<Reply>;
};

export type Ending = {
  studios: string[];
  plan: Plan;
  status: Status;
  /** Whether a real booking was accepted; null from a store that cannot try one. */
  newBookings: boolean | null;
  /** Critical alerts asking an operator to look at this purchase. */
  operatorAlerts: string[];
};

export type RehearsalStore = {
  newOwner(): Promise<Owner>;
  signedIn(owner: Owner): SignedInClient;
  /** Moves the unpaid invoice's first failure eight days back: Hone's pause is decided by the database clock. */
  passGracePeriod(owner: Owner): Promise<void>;
  ending(owner: Owner): Promise<Ending>;
};

type Mail = { to: string; subject: string; text: string };
const OPERATOR = "signups@example.test";
const WEBHOOK_SECRET = "whsec_rehearsal";
const CRON_SECRET = "cron_rehearsal";
const ORIGIN = "https://rehearsal.example.test";

/** Like the real provider: a repeated idempotency key returns the first answer and delivers nothing. */
class Mailbox {
  readonly delivered: Mail[] = [];
  private readonly keys = new Map<string, string>();
  readonly transport = {
    emails: {
      send: async (mail: { to: string | string[]; subject: string; text: string }, options?: { idempotencyKey?: string }) => {
        const key = options?.idempotencyKey;
        if (!key) return { data: null, error: { name: "missing_idempotency_key" } };
        const known = this.keys.get(key);
        if (known) return { data: { id: known }, error: null };
        const id = "email_" + (this.keys.size + 1);
        this.keys.set(key, id);
        this.delivered.push({ to: [mail.to].flat().join(","), subject: mail.subject, text: mail.text });
        return { data: { id }, error: null };
      },
    },
  };
  to(address: string): Mail[] {
    return this.delivered.filter((mail) => mail.to === address);
  }
}

const OWNER_EMAILS: readonly [OwnerEmail | "welcome", RegExp][] = [
  ["welcome", /^\[Test\] Welcome to Hone/],
  ["receipt", /subscription receipt$|payment went through$|subscription is active( again)?$/],
  ["payment failed", /payment failed$/],
  ["bookings paused", /are paused in Hone$/],
  ["cancellation scheduled", /subscription ends on /],
  ["subscription canceled", /subscription was canceled$/],
];
function kindOf(mail: Mail): OwnerEmail | "welcome" {
  const kind = OWNER_EMAILS.find(([, subject]) => subject.test(mail.subject))?.[0];
  if (!kind) throw new Error("an email the rehearsal does not know: " + mail.subject);
  return kind;
}

class Redirected extends Error {
  constructor(readonly to: string) {
    super("redirect " + to);
  }
}

const stage: { stripe: FakeStripe; mailbox: Mailbox; client: SignedInClient | null; owner: Owner | null; studio: string | null } = {
  stripe: new FakeStripe(), mailbox: new Mailbox(), client: null, owner: null, studio: null,
};

type Shipped = {
  webhook: (request: Request) => Promise<Response>;
  emailJob: (request: Request) => Promise<Response>;
  signUp: (form: FormData) => Promise<unknown>;
  change: (studio: string, version: string | null, form: FormData) => Promise<unknown>;
  restart: (studio: string, form: FormData) => Promise<unknown>;
  sign: (payload: string) => string;
};
let shipped: Shipped;

const LOCAL = new Set(["localhost", "127.0.0.1", "::1"]);
/** Refuses every connection that leaves this machine, whatever a fake missed. */
function refuseNetwork(): void {
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const target = [args[0]].flat()[0] as { host?: string } | number | string;
    const host = (typeof target === "object" ? target.host : typeof args[1] === "string" ? args[1] : undefined) ?? "localhost";
    if (!LOCAL.has(host)) {
      stage.stripe.problems.push("a connection to " + host + " was refused");
      throw new Error("the rehearsal has no network: " + host);
    }
    return Reflect.apply(connect, this, args);
  } as typeof connect;
}

/** Puts the three fakes in place, then loads the shipped code. Call once, from beforeAll. */
export async function loadShippedCode(): Promise<void> {
  refuseNetwork();
  vi.doMock("stripe", async (importOriginal) => {
    const actual = await importOriginal<typeof import("stripe")>();
    const Real = actual.default;
    class RehearsalStripe extends Real {
      constructor(key: string, config?: ConstructorParameters<typeof Real>[1]) {
        super(key, { ...config, httpClient: Real.createFetchHttpClient(((input: unknown, init?: RequestInit) => stage.stripe.fetch(input, init)) as typeof fetch) });
      }
    }
    return { ...actual, default: RehearsalStripe };
  });
  vi.doMock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirected(to); } }));
  vi.doMock("next/cache", () => ({ revalidatePath: () => undefined }));
  vi.doMock("@/lib/supabase/server", () => ({
    createClient: async () => {
      const { owner, client } = stage;
      if (!owner || !client) throw new Error("nobody is signed in");
      const seats = { select: () => seats, eq: () => seats, limit: () => client.receptionistSeats() };
      return {
        auth: { getUser: async () => ({ data: { user: { id: owner.id, email: owner.email, email_confirmed_at: "2026-01-01T00:00:00Z" } } }) },
        rpc: (fn: string, args?: Record<string, unknown>) => client.rpc(fn, args),
        from: (table: string) => {
          if (table !== "studio_receptionists") throw new Error("the rehearsal's signed-in client cannot read " + table);
          return seats;
        },
      };
    },
  }));
  vi.doMock("@/lib/supabase/queries", () => ({
    requirePractitionerWithStudio: async () => ({ studio: { id: stage.studio }, practitioner: { role: "owner" } }),
  }));
  vi.doMock("@/lib/email/client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/email/client")>()),
    getResendTransport: () => stage.mailbox.transport,
  }));
  // One at a time, Stripe first: loaded in parallel, the billing client can bind the real SDK before its fake is ready.
  const { default: Stripe } = await import("stripe");
  const { POST } = await import("@/app/api/billing/webhook/route");
  const { GET } = await import("@/app/api/cron/subscription-emails/route");
  const checkout = await import("@/app/(auth)/no-access/checkout-action");
  const settings = await import("@/app/(app)/settings/subscription/actions");
  if (Stripe.name !== "RehearsalStripe") throw new Error("the Stripe SDK was not replaced");
  shipped = {
    webhook: POST, emailJob: GET, signUp: checkout.beginStudioCheckout,
    change: settings.changeSubscription, restart: settings.restartSubscription,
    sign: (payload) => Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }),
  };
}

export function rehearsalEnv(owner: Owner): Record<string, string | undefined> {
  return {
    HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_rehearsal", HONE_BILLING_WEBHOOK_SECRET: WEBHOOK_SECRET, HONE_BILLING_ACCOUNT_ID: undefined,
    HONE_STRIPE_PRICE_SOLO: SOLO_PRICE, HONE_STRIPE_PRICE_STUDIO: STUDIO_PRICE,
    HONE_SELF_SERVE_CHECKOUT_ENABLED: "true", HONE_BILLING_RUNTIME_ENABLED: "true", HONE_BILLING_ACCEPTANCE_EMAILS: undefined,
    HONE_BILLING_TEST_RECIPIENT: owner.email, HONE_BILLING_TEST_RECIPIENT_ALLOWLIST: undefined,
    NEXT_PUBLIC_APP_ORIGIN: ORIGIN, CRON_SECRET, SIGNUP_ALERT_RECIPIENTS: OPERATOR, OPS_ALERT_EMAILS: undefined,
    RESEND_API_KEY: undefined, HONE_E2E_FAKE_RESEND: undefined, VERCEL: undefined, VERCEL_ENV: undefined, VERCEL_PROJECT_PRODUCTION_URL: undefined,
  };
}

async function press(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
  } catch (error) {
    if (error instanceof Redirected) return error.to;
    throw error;
  }
  throw new Error("the action sent the owner nowhere");
}

export type Outcome = {
  ending: Ending;
  charges: { amount: number; number: string }[];
  ownerEmails: string[];
  receiptsFor: string[];
  /** The money lines of every receipt and unpaid notice, in the order sent. */
  amountsTold: string[][];
  operatorEmails: string[];
};

export class Rehearsal {
  readonly stripe: FakeStripe;
  readonly mailbox = new Mailbox();
  /** Every event Stripe has sent, so a test can send one again. */
  readonly history: StripeEvent[] = [];
  private waiting: StripeEvent[] = [];
  private owner!: Owner;

  constructor(private readonly store: RehearsalStore, private readonly plan: Plan, private readonly delivery: Delivery, place: TaxPlace = "no sales tax") {
    this.stripe = new FakeStripe(place);
  }

  private async begin(): Promise<void> {
    this.owner = await this.store.newOwner();
    Object.assign(stage, { stripe: this.stripe, mailbox: this.mailbox, owner: this.owner, client: this.store.signedIn(this.owner), studio: null });
    for (const [name, value] of Object.entries(rehearsalEnv(this.owner))) vi.stubEnv(name, value);
  }

  /** One press of one request at a time, for a test that decides the order itself. */
  async meet(): Promise<void> {
    await this.begin();
  }
  pressOnce(plan: Plan = this.plan): Promise<string> {
    return press(() => this.signUp(plan));
  }
  pressRestart(): Promise<string> {
    return press(() => this.restart());
  }
  async endsAtOnce(): Promise<void> {
    stage.studio = (await this.store.ending(this.owner)).studios[0];
    await this.cancelInStripe();
  }
  /** The buyer pays this page, if Stripe still takes it, and Stripe tells Hone at once. */
  async payAndTell(page: string): Promise<void> {
    this.stripe.payCheckout(page);
    const events = this.stripe.takeEvents();
    this.history.push(...events);
    for (const event of events) for (let round = 0; (await this.post(event)) !== 200; round++) if (round === 5) throw new Error("Hone keeps refusing " + event.type);
  }

  /** The buyer pays while Hone's setting for the plan's price is wrong. Returns what the owner was sent by then. */
  async payWhilePriceSettingIsWrong(): Promise<string[]> {
    await this.begin();
    await this.perform("signs up and pays");
    vi.stubEnv(this.priceSetting, "price_rehearsalWrong");
    this.waiting.push(...this.stripe.takeEvents());
    await this.arrive();
    return this.mailbox.to(this.owner.email).map((mail) => mail.subject);
  }

  /** The owner presses the button, once or as two presses at the same moment, and is sent to these pages. */
  async pressPay(): Promise<string[]> {
    return this.press(() => this.signUp());
  }

  async pay(pages: readonly string[]): Promise<void> {
    this.payEach(pages);
    this.waiting.push(...this.stripe.takeEvents());
    await this.arrive();
  }

  /** The operator gives the money back and cancels in Stripe, and Stripe tells Hone. */
  async cancelInStripe(): Promise<void> {
    this.stripe.cancelNow(this.stripe.latestSubscription());
    this.waiting.push(...this.stripe.takeEvents());
    await this.arrive();
  }

  /** Hone starts to sell another price while this studio still pays the old one, and then the studio renews. */
  async renewAfterNewPrice(earlier: string): Promise<Outcome> {
    const paid = this.plan === "solo" ? SOLO_PRICE : STUDIO_PRICE;
    vi.stubEnv(this.priceSetting, "price_rehearsalNew");
    vi.stubEnv("HONE_STRIPE_EARLIER_PRICES", earlier.replace("PAID", paid));
    await this.perform("renews");
    this.waiting.push(...this.stripe.takeEvents());
    await this.arrive();
    return this.outcome();
  }

  correctPriceSetting(): void {
    vi.stubEnv(this.priceSetting, this.plan === "solo" ? SOLO_PRICE : STUDIO_PRICE);
  }

  private get priceSetting(): string {
    return this.plan === "solo" ? "HONE_STRIPE_PRICE_SOLO" : "HONE_STRIPE_PRICE_STUDIO";
  }

  async run(steps: readonly Step[]): Promise<Outcome> {
    await this.begin();
    for (const step of steps) {
      if (OWNER_STEPS.has(step) || step === "seven days pass") await this.arrive();
      await this.perform(step);
      this.waiting.push(...this.stripe.takeEvents());
      if (this.delivery === "in order" || this.delivery === "repeated") await this.arrive();
      await this.runJobs();
    }
    await this.arrive();
    return this.outcome();
  }

  async outcome(): Promise<Outcome> {
    expect(this.stripe.problems, "requests the fake Stripe could not answer").toEqual([]);
    const owner = this.mailbox.to(this.owner.email);
    return {
      ending: await this.store.ending(this.owner),
      charges: this.stripe.charges.map(({ amount, number }) => ({ amount, number })),
      ownerEmails: owner.map(kindOf),
      receiptsFor: owner.filter((mail) => kindOf(mail) === "receipt").map((mail) => /Invoice (\S+)/.exec(mail.text)?.[1] ?? "no invoice number"),
      amountsTold: owner.map((mail) => mail.text.split("\n").filter((l) => /^(Subtotal|Tax|Total|Credit used|Amount paid|Outstanding on this invoice): /.test(l))).filter((told) => told.length > 0),
      operatorEmails: this.mailbox.to(OPERATOR).map((mail) => mail.subject),
    };
  }

  /** Delivers these events the way Stripe does: anything but a 2xx is sent again later. */
  async send(events: readonly StripeEvent[]): Promise<void> {
    let left = [...events];
    for (let round = 0; left.length > 0; round++) {
      if (round === 5) throw new Error("Stripe is still retrying: " + left.map((e) => e.type).join(", "));
      const refused: StripeEvent[] = [];
      for (const event of left) {
        const answers = await Promise.all(Array.from({ length: this.delivery === "repeated" ? 2 : 1 }, () => this.post(event)));
        if (answers.some((status) => status !== 200)) refused.push(event);
      }
      left = refused;
    }
    await this.runJobs();
  }

  private async arrive(): Promise<void> {
    if (this.waiting.length === 0) return;
    const events = this.delivery === "out of order" ? this.waiting.toReversed() : this.waiting;
    this.waiting = [];
    this.history.push(...events);
    await this.send(events);
  }

  private async post(event: StripeEvent): Promise<number> {
    const body = JSON.stringify(event);
    const response = await shipped.webhook(new Request(ORIGIN + "/api/billing/webhook", {
      method: "POST", body, headers: { "content-type": "application/json", "stripe-signature": shipped.sign(body) },
    }));
    return response.status;
  }

  protected async runJobs(): Promise<void> {
    for (let n = 0; n < (this.delivery === "repeated" ? 2 : 1); n++) {
      const headers = { authorization: "Bearer " + CRON_SECRET };
      const emails = await shipped.emailJob(new Request(ORIGIN + "/api/cron/subscription-emails", { headers }));
      expect({ status: emails.status, ...(await emails.json()) }, "the email job").toMatchObject({ status: 200, failures: 0 });
    }
  }

  private async press(action: () => Promise<unknown>): Promise<string[]> {
    return Promise.all(Array.from({ length: this.delivery === "repeated" ? 2 : 1 }, () => press(action)));
  }

  private signUp(plan: Plan = this.plan): Promise<unknown> {
    const form = new FormData();
    form.set("plan", plan);
    this.agree(form, plan);
    form.set("country", "US");
    return shipped.signUp(form);
  }

  private agree(form: FormData, plan: Plan): FormData {
    form.set("charge_consent", chargeConsentValue(plan));
    form.set("consent", POLICY_PUBLISHED_ON);
    return form;
  }

  private async restart(): Promise<unknown> {
    return shipped.restart(stage.studio!, this.agree(new FormData(), (await this.store.ending(this.owner)).plan));
  }

  private async change(target: Plan | "cancel" | "resume"): Promise<void> {
    const client = this.store.signedIn(this.owner);
    const { data: status } = await client.rpc("my_hone_billing_status", { p_studio: stage.studio });
    const form = new FormData();
    form.set("target", target);
    if (target === "cancel") form.set("confirm", "cancel-at-period-end");
    if (target === "solo" || target === "studio") {
      const startsOn = formatBillingDate(this.stripe.renewsAt(this.stripe.latestSubscription()), null);
      form.set("charge_consent", planChangeConsentValue(target, startsOn));
    }
    if (target === "solo") {
      const { data: impact } = await client.rpc("my_hone_solo_impact", { p_studio: stage.studio });
      form.set("teamVersion", (impact as { version: string }).version);
    }
    const version = (status as { change_id: string | null }).change_id;
    const answers = await this.press(() => shipped.change(stage.studio!, version, form));
    // A second press that lands after the first has finished is told the page is out of date.
    const [refused, accepted] = [answers.filter((to) => to.endsWith("?error=stale")), answers.filter((to) => to.includes("?notice="))];
    expect(accepted.length, "the owner's " + target + ": " + answers.join(" ")).toBeGreaterThan(0);
    expect(refused.length + accepted.length, "the owner's " + target + ": " + answers.join(" ")).toBe(answers.length);
  }

  private payEach(pages: readonly string[]): void {
    const checkouts = pages.filter((to) => to.startsWith("https://checkout.stripe.com/"));
    expect(this.stripe.problems, "requests the fake Stripe could not answer").toEqual([]);
    expect(checkouts.length, "the owner reaches Stripe").toBeGreaterThan(0);
    for (const page of checkouts) this.stripe.payCheckout(page);
  }

  private async perform(step: Step): Promise<void> {
    if (step === "signs up and pays") return this.payEach(await this.press(() => this.signUp()));
    if (step === "presses Pay twice, returns, and pays") {
      const pages = await Promise.all([press(() => this.signUp()), press(() => this.signUp())]);
      pages.push(await press(() => this.signUp()));
      return this.payEach(pages);
    }
    // A Stripe step can come before Hone has heard of the purchase, so only the owner's own steps look for a studio.
    if (OWNER_STEPS.has(step)) stage.studio = (await this.store.ending(this.owner)).studios[0];
    // Stripe's own current subscription: with its events still waiting, Hone may not know it yet.
    const subscription = this.stripe.latestSubscription();
    switch (step) {
      case "renews": return this.stripe.renew(subscription, "good");
      case "renewal is declined": return this.stripe.renew(subscription, "declined");
      case "is declined again": return this.stripe.retry(subscription, "declined");
      case "card is fixed": return this.stripe.retry(subscription, "good");
      case "paid period ends": return this.stripe.endPeriod(subscription);
      case "Stripe gives up": return this.stripe.giveUp(subscription);
      case "gets a month of credit": return this.stripe.giveCredit(subscription, "one month");
      case "gets $10 of credit": return this.stripe.giveCredit(subscription, 1000);
      case "seven days pass": return this.store.passGracePeriod(this.owner);
      case "changes plan": return this.change((await this.store.ending(this.owner)).plan === "solo" ? "studio" : "solo");
      case "cancels": return this.change("cancel");
      case "undoes the cancellation": return this.change("resume");
      case "comes back and pays": return this.payEach(await this.press(() => this.restart()));
    }
  }
}

function lasting({ ending: { studios, plan, status, newBookings }, ...rest }: Outcome) {
  return { ...rest, ending: { studios, plan, status, newBookings } };
}

/** A first payment Hone refused because of its own wrong setting: corrected, then sent again from Stripe, it opens one studio. */
export async function expectOneStudioAfterTheCorrection(rehearsal: Rehearsal, plan: Plan): Promise<void> {
  expect(await rehearsal.payWhilePriceSettingIsWrong(), "emails while the payment is refused").toEqual([]);
  rehearsal.correctPriceSetting();
  await rehearsal.send(rehearsal.history);
  const outcome = await rehearsal.outcome();
  expect(outcome.ending, "ending").toMatchObject({ studios: [expect.any(String)], plan, status: "active", operatorAlerts: ["paid_invoice_unrecognized_for_operator"] });
  expect(outcome.charges.map((c) => c.amount), "charges").toEqual([AMOUNT[plan]]);
  expect(outcome.ownerEmails.toSorted(), "owner emails").toEqual(["receipt", "welcome"]);
  await rehearsal.send(rehearsal.history);
  expect(await rehearsal.outcome(), "the same event once more").toEqual(outcome);
}

/** Refused, then refunded and canceled in Stripe: only that lets the same buyer in again, once, and the first payment never counts. */
export async function expectOneStudioAfterStartingAgain(rehearsal: Rehearsal, plan: Plan): Promise<void> {
  const told = (pages: string[]) => [...new Set(pages.map((to) => new URL(to, ORIGIN).searchParams.get("reason")))];
  await rehearsal.payWhilePriceSettingIsWrong();
  rehearsal.correctPriceSetting();
  const [refused] = rehearsal.stripe.subscriptions.values();
  for (const status of ["active", "past_due", "unpaid", "incomplete"] as const) {
    Object.assign(refused, { status });
    expect(told(await rehearsal.pressPay()), "while the first subscription is " + status).toEqual(["confirming-payment"]);
  }
  expect(rehearsal.stripe.sessions.size, "Checkouts before Stripe says it is over").toBe(1);
  await rehearsal.cancelInStripe();
  // Constraint: two presses at the same moment have two fair orders. The second may start after the first has closed the old purchase; then it gets the one new Checkout (null).
  const first = told(await rehearsal.pressPay());
  expect(first, "the first press after it").toContain("checkout-expired");
  expect(first.filter((reason) => reason !== "checkout-expired" && reason !== null), "no other answer").toEqual([]);
  const pages = await rehearsal.pressPay();
  expect(rehearsal.stripe.sessions.size, "one new Checkout for two presses").toBe(2);
  await rehearsal.pay(pages);
  const outcome = await rehearsal.outcome();
  expect(outcome.ending, "ending").toMatchObject({ studios: [expect.any(String)], plan, status: "active" });
  expect(outcome.charges.map((c) => c.amount), "the refunded charge and the new one").toEqual([AMOUNT[plan], AMOUNT[plan]]);
  expect(outcome.receiptsFor, "the receipt is for the new one").toEqual([outcome.charges[1].number]);
  await rehearsal.send(rehearsal.history);
  const after = await rehearsal.outcome();
  expect(lasting(after), "every old event once more, the refused payment too").toEqual(lasting(outcome));
  expect(after.ending.operatorAlerts, "the operator hears of the old payment again, it opens nothing")
    .toEqual([...outcome.ending.operatorAlerts, "paid_invoice_refused_for_operator"]);
}

/** After every old event is sent once more: nothing changed, and no operator is alarmed. */
export function expectNothingNew(after: Outcome, before: Outcome): void {
  expect(lasting(after), "what old events must not change").toEqual(lasting(before));
  expect(after.ending.operatorAlerts.toSorted(), "operator alerts after old events").toEqual([]);
}

const AMOUNT = { solo: 4900, studio: 9900 } as const;

/** The whole promise in one place: one studio, one charge per bill, one email per fact, and no false alarm. */
export function expectOnce(outcome: Outcome, scenario: Scenario, plan: Plan, delivery: Delivery, place: TaxPlace = "no sales tax"): void {
  const other: Plan = plan === "solo" ? "studio" : "solo";
  const late = delivery === "delayed" || delivery === "out of order";
  const emails = late ? scenario.emails.filter((kind) => !scenario.notSentWhenLate?.includes(kind)) : scenario.emails;
  expect(outcome.ending.studios, "studios").toHaveLength(1);
  const bills = scenario.charges.map((which) => {
    const base = AMOUNT[which === "other plan" ? other : plan];
    const total = base + taxOn(base, place);
    return { base, total, credit: which.includes("(all") ? total : which.includes("($10") ? 1000 : 0 };
  });
  const dollars = (cents: number) => "$" + (cents / 100).toFixed(2) + " USD";
  const receipt = ({ base, total, credit }: (typeof bills)[number]) => [
    "Subtotal: " + dollars(base), "Tax: " + dollars(total - base), "Total: " + dollars(total), ...(credit > 0 ? ["Credit used: " + dollars(credit)] : []),
    "Amount paid: " + dollars(total - credit),
  ];
  expect(outcome.charges.map((c) => c.amount), "charges").toEqual(bills.map((bill) => bill.total - bill.credit));
  expect(outcome.receiptsFor.toSorted(), "one receipt for each charge").toEqual(outcome.charges.map((c) => c.number).toSorted());
  const [receipts, unpaid] = [outcome.amountsTold.filter((told) => told.length > 1), outcome.amountsTold.filter((told) => told.length === 1)];
  expect(receipts.map(String).toSorted(), "amounts on the receipts").toEqual(bills.map((bill) => String(receipt(bill))).toSorted());
  for (const [line] of unpaid) expect(line, "amount on the unpaid notice").toBe("Outstanding on this invoice: " + dollars(AMOUNT[plan] + taxOn(AMOUNT[plan], place)));
  expect(outcome.ownerEmails.filter((kind) => kind !== "receipt").toSorted(), "owner emails").toEqual(["welcome", ...emails].toSorted());
  expect(outcome.operatorEmails, "operator emails").toEqual([expect.stringMatching(/^Paid Hone studio created/)]);
  expect(outcome.ending, "ending").toMatchObject({
    plan: scenario.steps.filter((step) => step === "changes plan").length % 2 === 0 ? plan : other,
    status: scenario.status, newBookings: outcome.ending.newBookings === null ? null : scenario.newBookings,
  });
  expect(outcome.ending.operatorAlerts, "operator alerts").toEqual([]);
}
