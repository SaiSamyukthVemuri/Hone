import { test, expect, type Frame, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type Stripe from "stripe";
import { openStripeTestClient } from "../scripts/lib/stripe-test-client.mjs";
import { sql } from "./helpers/seed";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import {
  E2E_APP_ORIGIN, E2E_MAILPIT_URL, E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV, PAID_SIGNUP_STRIPE_TEST,
} from "./helpers/local-env";
import { markResendLedger, readResendLedger, type ResendLedgerMark } from "./helpers/resend-ledger";

// HON-70: the paid self-serve purchase in a real browser, in Stripe TEST mode. A synthetic buyer signs in by email code,
// pays on Stripe's hosted Checkout with a test card, and the real test-mode invoice.paid event is delivered to the local
// webhook, signed with this run's secret (the test account's own endpoints point elsewhere). The webhook re-reads the
// invoice and subscription from Stripe, so the studio is provisioned from Stripe's record, not from a fixture.
//
// Armed only by HONE_E2E_PAID_SIGNUP_STRIPE_TEST=1 with a sk_test_ billing key (e2e/helpers/local-env.ts); every
// ordinary run skips it and keeps self-serve checkout off. The webhook route never accepts a live event.
//
// Sam (16 Dec): every new studio chooses its country, Canada (clients pay in CAD) or the United States (USD), with no
// default. The Hone subscription itself is billed in USD either way. The choice arrives with HON-89
// (lib/billing/signup-country.ts); on a tree without it the Canada cells are skipped and the United States cells record
// that the studio was set to US/USD without a choice.

const COUNTRY_CHOICE = existsSync(path.join(__dirname, "../lib/billing/signup-country.ts"));
const PLANS = [
  { key: "solo", label: "Solo" },
  { key: "studio", label: "Studio" },
] as const;
const COUNTRIES = [
  { code: "CA", currency: "cad", label: "Canada" },
  { code: "US", currency: "usd", label: "United States" },
] as const;
type Plan = (typeof PLANS)[number];
type Country = (typeof COUNTRIES)[number];

test.skip(!PAID_SIGNUP_STRIPE_TEST, "Stripe test-mode run only: set HONE_E2E_PAID_SIGNUP_STRIPE_TEST=1 with a sk_test_ billing key");
test.setTimeout(240_000);

let stripeClient: Stripe | null = null;
function stripe(): Stripe {
  const key = process.env.HONE_BILLING_STRIPE_SECRET_KEY ?? "";
  if (!key.startsWith("sk_test_")) throw new Error("the paid signup spec runs only with a Stripe test key");
  stripeClient ??= openStripeTestClient(key);
  return stripeClient;
}

const subscriptionsToCancel = new Set<string>();
test.afterAll(async () => {
  // Test-mode subscriptions would otherwise renew monthly in the sandbox.
  for (const id of subscriptionsToCancel) {
    await stripe().subscriptions.cancel(id).catch(() => undefined);
  }
});

function skipWithoutCountryChoice(country: Country) {
  test.skip(!COUNTRY_CHOICE && country.code === "CA", "this tree has no country choice at signup (HON-89, #2147)");
}

async function emailCode(email: string, exclude: string[]): Promise<string> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const list = await fetch(`${E2E_MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`).then(
      (r) => r.json() as Promise<{ messages?: Array<{ ID: string }> }>,
    );
    const fresh = (list.messages ?? []).find((m) => !exclude.includes(m.ID));
    if (fresh) {
      const message = await fetch(`${E2E_MAILPIT_URL}/api/v1/message/${fresh.ID}`).then((r) => r.json() as Promise<{ Text: string }>);
      const code = /enter the code:\s*(\d{6,10})/.exec(message.Text ?? "")?.[1];
      if (code) return code;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`no sign-in code for ${email} reached Mailpit`);
}

async function signUpWithEmailCode(page: Page, email: string, plan: Plan) {
  await page.goto(`/signup?plan=${plan.key}`);
  await expect(page.getByRole("heading", { name: "Start your studio" })).toBeVisible();
  await page.getByLabel("Email address").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: "Send me a code" }).click();
  await page.getByLabel("Email code").fill(await emailCode(email, seen));
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForURL(new RegExp(`/no-access\\?plan=${plan.key}$`), { timeout: 30_000 });
}

async function signInWithMagicLink(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  await page.goto(await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen }));
  await page.waitForURL(/\/dashboard/, { timeout: 30_000 });
}

/** Chooses the studio's country inside `form`. The choice is required and nothing is chosen for the buyer. */
async function chooseCountry(form: Locator, country: Country, kept: Country | null = null) {
  const choice = form.getByRole("group", { name: "Where is your studio?" });
  if (!COUNTRY_CHOICE) {
    await expect(choice).toHaveCount(0);
    return;
  }
  for (const option of COUNTRIES) await expect(choice.getByRole("radio", { name: new RegExp(option.label) })).toBeChecked({ checked: option === kept });
  await choice.getByRole("radio", { name: new RegExp(country.label) }).check();
}

/** Stripe's hosted Checkout renders its card form inside an Elements frame; this finds whichever frame holds it. */
async function checkoutFormFrame(page: Page): Promise<Frame> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (await frame.locator('input[name="number"]').count().catch(() => 0)) return frame;
    }
    await page.waitForTimeout(500);
  }
  throw new Error("Stripe Checkout's card form did not appear");
}

/** Stripe Tax needs the whole billing address. Oregon has no sales tax, so the amount does not depend on the test account's registrations. */
async function fillBillingAddress(page: Page, form: Frame) {
  const box = (name: RegExp) => form.getByRole("textbox", { name }).first();
  await form.getByRole("combobox", { name: /country/i }).first().selectOption("US");
  const byHand = form.getByText("Enter address manually");
  const line = () => form.getByRole("combobox", { name: /address line 1|^address/i }).or(box(/address line 1|^address/i)).first();
  await line().click();
  await line().pressSequentially("1221 S", { delay: 60 });
  await byHand.click({ timeout: 5_000 }).catch(() => undefined);
  await line().fill("1221 SW 4th Ave");
  await page.keyboard.press("Escape");
  await box(/city/i).fill("Portland");
  await box(/postal|zip/i).fill("97204");
  await form.getByRole("combobox", { name: /state/i }).first().selectOption("OR");
  await page.keyboard.press("Tab");
}

async function payOnStripeCheckout(page: Page): Promise<string> {
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 60_000 });
  const sessionId = /\/(cs_test_[A-Za-z0-9]+)/.exec(page.url())?.[1];
  expect(sessionId, "a Stripe TEST-mode Checkout Session").toBeTruthy();
  const form = await checkoutFormFrame(page);
  await form.locator('input[name="number"]').fill("4242 4242 4242 4242");
  await form.locator('input[name="expiry"]').fill("12 / 34");
  await form.locator('input[name="cvc"]').fill("123");
  await form.locator('input[name="name"]').fill("E2E Buyer");
  await fillBillingAddress(page, form);
  // Stripe drops a press while it works out the tax for the address. Pressing again is safe: a session is paid once at most.
  await expect(async () => {
    if (new URL(page.url()).origin !== E2E_APP_ORIGIN) await form.getByTestId("payment-form-submit-button").click({ timeout: 2_000 }).catch(() => undefined);
    await page.waitForURL((url) => url.origin === E2E_APP_ORIGIN, { timeout: 15_000 });
  }).toPass({ timeout: 120_000 });
  return sessionId as string;
}

type Attempt = { id: string; state: string; plan: string; session_id: string | null; session_url: string | null; studio_id: string | null };
async function attempts(email: string): Promise<Attempt[]> {
  return sql<Attempt>(
    `select id, state, plan, session_id, session_url, studio_id from public.hone_signup_attempts
      where lower(owner_email) = lower($1) order by created_at`,
    [email],
  );
}

/** The real invoice.paid event Stripe recorded for this Checkout Session's subscription. */
async function invoicePaidEvent(sessionId: string): Promise<string> {
  const session = await stripe().checkout.sessions.retrieve(sessionId);
  expect(session.livemode).toBe(false);
  const subscription = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
  expect(subscription, "the paid Checkout Session has a subscription").toBeTruthy();
  subscriptionsToCancel.add(subscription as string);
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const events = await stripe().events.list({ type: "invoice.paid", created: { gte: Math.floor(Date.now() / 1000) - 3600 }, limit: 100 });
    const event = events.data.find((e) => {
      const invoice = e.data.object as unknown as { subscription?: string | null; parent?: { subscription_details?: { subscription?: string } } };
      return (invoice.subscription ?? invoice.parent?.subscription_details?.subscription) === subscription;
    });
    if (event) {
      expect(event.livemode).toBe(false);
      return JSON.stringify(event);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`no invoice.paid event for ${subscription}`);
}

async function deliver(payload: string): Promise<number> {
  const secret = process.env.HONE_E2E_BILLING_WEBHOOK_SECRET as string;
  const response = await fetch(`${E2E_APP_ORIGIN}/api/billing/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": stripe().webhooks.generateTestHeaderString({ payload, secret }) },
    body: payload,
  });
  return response.status;
}

/** Delivers the event, then replays it once in sequence and twice at the same time. Every delivery is acknowledged. */
async function deliverWithReplays(payload: string) {
  expect(await deliver(payload)).toBe(200);
  expect(await deliver(payload)).toBe(200);
  expect(await Promise.all([deliver(payload), deliver(payload)])).toEqual([200, 200]);
}

async function purchaseState(attemptId: string, userId: string, eventId: string) {
  const [row] = await sql<Record<string, string | number | null>>(
    `select a.state,
            (select count(*)::int from public.practitioners p where p.user_id = $2 and p.role = 'owner' and p.active) as owned_studios,
            (select count(*)::int from public.practitioners p where p.studio_id = a.studio_id) as members,
            (select count(*)::int from public.hone_billing_events e where e.id = $3) as events,
            (select count(*)::int from public.studio_welcome_emails w where w.studio_id = a.studio_id) as welcomes,
            (select count(*)::int from public.hone_subscription_notices n where n.attempt_id = a.id and n.kind = 'receipt') as receipts,
            (select count(*)::int from public.platform_rollout_studios r where r.studio_id = a.studio_id and r.rollout_key = 'front_desk') as front_desk,
            j.payment_country, j.payment_currency
       from public.hone_signup_attempts a
       left join public.studio_payment_jurisdictions j on j.studio_id = a.studio_id
      where a.id = $1`,
    [attemptId, userId, eventId],
  );
  return row;
}

async function userId(email: string): Promise<string> {
  const [row] = await sql<{ id: string }>("select id from auth.users where lower(email) = lower($1)", [email]);
  return row.id;
}

// Constraint: Kappa answers 404 to every cron call (middleware.ts), so there the webhook alone sends the emails.
const SCHEDULER = readFileSync(path.join(__dirname, "../next.config.ts"), "utf8").includes('KAPPA_OWNER_ACCEPTANCE: "true"') ? 404 : 200;
/** The welcome is sent by the webhook's own drain or, behind older queued welcomes, by the scheduler; either way once. */
async function expectOneWelcome(mark: ResendLedgerMark, email: string) {
  const welcomes = () => readResendLedger(mark, { to: email }).filter((m) => m.subject.startsWith("Welcome to Hone"));
  const runScheduler = () =>
    fetch(`${E2E_APP_ORIGIN}/api/cron/subscription-emails`, { headers: { authorization: `Bearer ${E2E_WEB_SERVER_ENV.CRON_SECRET}` } });
  const deadline = Date.now() + 90_000;
  while (welcomes().length === 0 && Date.now() < deadline) {
    expect((await runScheduler()).status).toBe(SCHEDULER);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  expect((await runScheduler()).status).toBe(SCHEDULER);
  expect(welcomes().map((m) => m.mode)).toEqual(["success"]);
}

/** An owner of an operator-arranged studio (no Hone subscription), signed in later by magic link. */
async function seedExistingOwner(runId: string): Promise<{ email: string; studioId: string }> {
  const email = `success+existing-${runId}@harness.local`;
  const [studio] = await sql<{ id: string }>(
    "insert into public.studios (name, owner_email, slug) values ($1, $2, $3) returning id",
    [`E2E Existing ${runId}`, email, `e2e-existing-${runId}`],
  );
  const response = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, email_confirm: true }),
  });
  expect(response.ok, "local GoTrue admin createUser").toBe(true);
  const { id } = (await response.json()) as { id: string };
  await sql(
    `insert into public.practitioners (studio_id, user_id, display_name, email, role, active,
       terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
     values ($1, $2, $3, $4, 'owner', true, now(), public.current_terms_version(), now(), public.current_privacy_version())`,
    [studio.id, id, `E2E Existing Owner ${runId}`, email],
  );
  return { email, studioId: studio.id };
}

for (const plan of PLANS) {
  for (const country of COUNTRIES) {
    test(`a new owner buys ${plan.label} for a studio in ${country.label}: one studio, however often the invoice is delivered`, async ({ page }) => {
      skipWithoutCountryChoice(country);
      const runId = randomUUID().slice(0, 8);
      const email = `success+paid-${plan.key}-${country.code.toLowerCase()}-${runId}@harness.local`;
      const mark = markResendLedger();

      await signUpWithEmailCode(page, email, plan);
      await expect(page.getByRole("heading", { name: "Review your subscription" })).toBeVisible();
      await expect(page.getByRole("list", { name: "Sign-up steps" }).locator("[aria-current=step]")).toContainText("Review");
      const form = page.locator("form", { has: page.getByRole("button", { name: "Continue to Stripe" }) });
      await expect(form.getByRole("heading", { name: `Hone ${plan.label}` })).toBeVisible();
      await chooseCountry(form, country);
      await expect(form.getByRole("status")).toHaveText(country.code === "CA" ? "Your clients pay in CAD. Hone bills you in USD." : "Your clients and your Hone subscription use USD.");
      await form.getByLabel(/I authorize Hone Care, Inc\. to charge the amount shown today/).check();
      await form.getByLabel(/I confirm that I am authorized to subscribe/).check();
      await form.getByRole("button", { name: "Continue to Stripe" }).click();
      const sessionId = await payOnStripeCheckout(page);
      await expect(page).toHaveURL(/\/no-access\?reason=confirming-payment/);
      await expect(page.getByRole("heading", { name: "Confirming your payment" })).toBeVisible();

      const [attempt] = await attempts(email);
      expect(attempt).toMatchObject({ state: "open", plan: plan.key, session_id: sessionId });
      const payload = await invoicePaidEvent(sessionId);
      await deliverWithReplays(payload);

      const expected = COUNTRY_CHOICE ? country : COUNTRIES[1];
      expect(await purchaseState(attempt.id, await userId(email), JSON.parse(payload).id)).toEqual({
        state: "paid", owned_studios: 1, members: 1, events: 1, welcomes: 1, receipts: 1,
        front_desk: plan.key === "studio" ? 1 : 0,
        payment_country: expected.code, payment_currency: expected.currency,
      });
      expect(await attempts(email)).toHaveLength(1);
      await expectOneWelcome(mark, email);

      // The waiting page notices the studio and opens it.
      await page.waitForURL(/\/dashboard/, { timeout: 60_000 });
    });
  }
}

for (const plan of PLANS) {
  for (const country of COUNTRIES) {
    test(`an existing owner buys another ${plan.label} studio in ${country.label}: one new studio, the first is untouched`, async ({ page }) => {
      skipWithoutCountryChoice(country);
      const runId = randomUUID().slice(0, 8);
      const owner = await seedExistingOwner(runId);
      const mark = markResendLedger();

      await signInWithMagicLink(page, owner.email);
      await page.goto(`/signup?plan=${plan.key}`);
      await expect(page.getByRole("heading", { name: "You already have a Hone studio" })).toBeVisible();
      const another = page.locator("form", { has: page.getByRole("button", { name: "Continue to payment for a new studio" }) });
      await another.getByLabel(/I want a separate, additional studio/).check();
      await chooseCountry(another, country);
      await another.getByLabel(/I authorize Hone Care, Inc\. to charge the amount shown today/).check();
      await another.getByLabel(/I confirm that I am authorized to subscribe/).check();
      await another.getByRole("button", { name: "Continue to payment for a new studio" }).click();
      const sessionId = await payOnStripeCheckout(page);
      await expect(page).toHaveURL(new RegExp(`/signup\\?plan=${plan.key}&reason=confirming-payment`));

      const [attempt] = await attempts(owner.email);
      expect(attempt).toMatchObject({ state: "open", plan: plan.key, session_id: sessionId });
      const payload = await invoicePaidEvent(sessionId);
      await deliverWithReplays(payload);

      const expected = COUNTRY_CHOICE ? country : COUNTRIES[1];
      expect(await purchaseState(attempt.id, await userId(owner.email), JSON.parse(payload).id)).toEqual({
        state: "paid", owned_studios: 2, members: 1, events: 1, welcomes: 1, receipts: 1,
        front_desk: plan.key === "studio" ? 1 : 0,
        payment_country: expected.code, payment_currency: expected.currency,
      });
      const [paid] = await attempts(owner.email);
      expect(paid.studio_id).not.toBe(owner.studioId);
      expect(await sql("select studio_id from public.hone_signup_attempts where studio_id = $1", [owner.studioId])).toEqual([]);
      await expectOneWelcome(mark, owner.email);

      await page.reload();
      await expect(page.locator("main h2", { hasText: /new studio$/ })).toHaveCount(1);
    });
  }
}

test("a buyer who leaves Checkout and comes back resumes the same session; after it expires they start a new one", async ({ page }) => {
  const plan = PLANS[1];
  const country = COUNTRIES[1];
  const runId = randomUUID().slice(0, 8);
  const email = `success+restart-${runId}@harness.local`;
  const form = page.locator("form", { has: page.getByRole("button", { name: "Continue to Stripe" }) });
  async function continueToStripe(kept: Country | null = null) {
    await chooseCountry(form, country, kept);
    await form.getByLabel(/I authorize Hone Care, Inc\. to charge the amount shown today/).check();
    await form.getByLabel(/I confirm that I am authorized to subscribe/).check();
    await form.getByRole("button", { name: "Continue to Stripe" }).click();
  }

  await signUpWithEmailCode(page, email, plan);
  await continueToStripe();
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 60_000 });
  const first = /\/(cs_test_[A-Za-z0-9]+)/.exec(page.url())?.[1];
  expect(first).toBeTruthy();

  // Back to Hone without paying (Checkout's cancel URL), then continue again: the open session is reused.
  await page.goto(`/no-access?plan=${plan.key}`);
  await continueToStripe();
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 60_000 });
  expect(/\/(cs_test_[A-Za-z0-9]+)/.exec(page.url())?.[1]).toBe(first);
  expect(await attempts(email)).toHaveLength(1);

  // The session expires at Stripe and the purchase is past its checkout window: the next continue says so.
  await stripe().checkout.sessions.expire(first as string);
  await sql("update public.hone_signup_attempts set created_at = created_at - interval '40 minutes' where lower(owner_email) = lower($1)", [email]);
  await page.goto(`/no-access?plan=${plan.key}`);
  await continueToStripe();
  await page.waitForURL(/\/no-access\?reason=checkout-expired&plan=studio/);
  await expect(page.getByRole("alert").filter({ hasText: /checkout has ended/ })).toHaveText(
    "Your previous checkout has ended. Choose your plan again.",
  );

  // Starting again opens a new session, and paying it provisions exactly one studio.
  await continueToStripe(country);
  const second = await payOnStripeCheckout(page);
  expect(second).not.toBe(first);
  const rows = await attempts(email);
  expect(rows.map((r) => r.state)).toEqual(["expired", "open"]);
  const payload = await invoicePaidEvent(second);
  await deliverWithReplays(payload);
  expect(await purchaseState(rows[1].id, await userId(email), JSON.parse(payload).id)).toMatchObject({ state: "paid", owned_studios: 1, members: 1 });
});

test("another plan and country close the earlier payment page first, and the payment belongs to the new choice", async ({ page }) => {
  const email = `success+replace-${randomUUID().slice(0, 8)}@harness.local`;
  const form = page.locator("form", { has: page.getByRole("button", { name: "Continue to Stripe" }) });
  async function agreeAndContinue() {
    await form.getByLabel(/I authorize Hone Care, Inc\. to charge the amount shown today/).check();
    await form.getByLabel(/I confirm that I am authorized to subscribe/).check();
    await form.getByRole("button", { name: "Continue to Stripe" }).click();
  }
  await signUpWithEmailCode(page, email, PLANS[0]);
  await chooseCountry(form, COUNTRIES[1]);
  await agreeAndContinue();
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, { timeout: 60_000 });
  const first = /\/(cs_test_[A-Za-z0-9]+)/.exec(page.url())?.[1] as string;

  await page.goto("/no-access?plan=solo&country=US");
  await form.getByRole("button", { name: "Change plan" }).click();
  await form.getByRole("radio", { name: /^Studio, \$99/ }).check();
  await chooseCountry(form, COUNTRIES[0], COUNTRIES[1]);
  await agreeAndContinue();
  const second = await payOnStripeCheckout(page);
  expect(second).not.toBe(first);
  expect((await stripe().checkout.sessions.retrieve(first)).status).toBe("expired");

  const rows = await attempts(email);
  expect(rows.map((r) => [r.state, r.plan, r.session_id])).toEqual([["expired", "solo", first], ["open", "studio", second]]);
  const consents = await sql(
    "select attempt_id, plan, price_minor from public.hone_checkout_consents where kind = 'recurring_charge' and attempt_id = any($1) order by price_minor", [rows.map((r) => r.id)]);
  expect(consents.map((c) => [c.attempt_id, c.plan, c.price_minor])).toEqual([[rows[0].id, "solo", 4900], [rows[1].id, "studio", 9900]]);
  const payload = await invoicePaidEvent(second);
  await deliverWithReplays(payload);
  expect(await purchaseState(rows[1].id, await userId(email), JSON.parse(payload).id)).toMatchObject({
    state: "paid", owned_studios: 1, members: 1, payment_country: "CA", payment_currency: "cad",
  });
});

test("the country is required: nothing is chosen for the buyer and checkout does not start without one", async ({ page }) => {
  test.skip(!COUNTRY_CHOICE, "this tree has no country choice at signup (HON-89, #2147)");
  const runId = randomUUID().slice(0, 8);
  const email = `success+country-${runId}@harness.local`;
  await signUpWithEmailCode(page, email, PLANS[0]);
  const form = page.locator("form", { has: page.getByRole("button", { name: "Continue to Stripe" }) });
  const choice = form.getByRole("group", { name: "Where is your studio?" });
  for (const option of COUNTRIES) await expect(choice.getByRole("radio", { name: new RegExp(option.label) })).not.toBeChecked();
  await form.getByLabel(/I authorize Hone Care, Inc\. to charge the amount shown today/).check();
  await form.getByLabel(/I confirm that I am authorized to subscribe/).check();
  await form.getByRole("button", { name: "Continue to Stripe" }).click();
  await expect(page).toHaveURL(/\/no-access\?plan=solo$/);
  expect(await attempts(email)).toEqual([]);
});
