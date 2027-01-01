import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { seedOperatorAuthUser, getClientIdByEmail, getIntakeTokenForClient, getStudioWeeklyDefaults } from "../e2e/helpers/seed";
import { fillOfferUpToReview, studioBySlug } from "../e2e/helpers/new-studio";
import { markResendLedger } from "../e2e/helpers/resend-ledger";
import { chartOneBlock, ledgerFor, signInAnywhere } from "../e2e/practitioner-journey-support/journey";
import { adminQuery, cleanupPaymentScenario, closePool, getSessionPaymentAttemptRows, idempotencySelectorForAttempt } from "./helpers/payment-fixture";
import {
  cleanupFakeStripeLedger, clearFakeStripeOutcome, configureFakeStripeOutcome, countEffectsForAccount, resetFakeStripeLedger,
} from "./helpers/fake-stripe-ledger-e2e";

// ONE NEW STUDIO, FROM SIGN-UP TO MONEY IN THE BOOKS. Every step uses what the step before it left behind (the invitation,
// the shared booking link, the intake, the visit, the portal), so a broken hand-over stops the run at the named step.
//
// Nothing leaves the machine: app email goes to the fake Resend ledger, sign-in mail to the local Mailpit, cards to the fake
// Stripe ledger, and each browser context refuses any request that is not to a local address. Synthetic names only.
//
// The journey is walked twice: with the booking steps a new studio starts with (0574), and with the earlier booking form, which
// other studios still use and which is chosen in the database, labelled SETUP.
//
// Four things a local run cannot do in the browser are done in the database, each labelled SETUP: time passing (a booked
// visit is moved into the past), reading the emailed portal link (the ledger keeps no bodies in this lane), typing a card into
// Stripe's own iframe, and a real (live) card payment, because Books leaves Stripe test payments out.

// Client sign-in links must stay out of downloadable browser artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });

const T = 20_000;
let run = "";
let SLUG = "";
let STUDIO = "";
let OWNER_EMAIL = "";
let CLIENT_EMAIL = "";
let CLIENT_NAME = "";
let ACCOUNT = "";
const CONSULTATION = "Journey Consultation";
const TREATMENT = "Journey Treatment";
const CONSENT = "Journey treatment consent";

const outside: string[] = [];
let studioId = "";

function newNames() {
  run = randomUUID().slice(0, 8);
  SLUG = `e2e-journey-${run}`;
  STUDIO = `E2E Journey Studio ${run}`;
  OWNER_EMAIL = `success+journey-owner-${run}@harness.local`;
  CLIENT_EMAIL = `success+journey-client-${run}@harness.local`;
  CLIENT_NAME = `Journey Client ${run}`;
  ACCOUNT = `acct_test_e2e_${run}`;
  studioId = "";
}

async function openContext(browser: Browser, options: { timezoneId?: string } = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(options);
  await context.route(
    (url) => /^https?:$/.test(url.protocol) && !["127.0.0.1", "localhost"].includes(url.hostname),
    (route) => {
      outside.push(new URL(route.request().url()).hostname);
      return route.abort();
    },
  );
  return { context, page: await context.newPage() };
}

async function one<R>(text: string, params: unknown[]): Promise<R> {
  const { rows } = await adminQuery(text, params);
  expect(rows).toHaveLength(1);
  return rows[0] as R;
}

const visits = async (clientId: string) =>
  (await adminQuery(`select id, service_id, status from public.appointments where studio_id = $1 and client_id = $2 order by created_at`, [studioId, clientId]))
    .rows as Array<{ id: string; service_id: string; status: string }>;

// SETUP: the visit's time arrives.
const visitHappened = (appointmentId: string, startedAgo: string, endedAgo: string) =>
  adminQuery(
    `update public.appointments set starts_at = now() - $2::interval, ends_at = now() - $3::interval where id = $1`,
    [appointmentId, startedAgo, endedAgo],
  );

// Books opens on this month. Just after midnight on the 1st the visits belong to the month before, in the studio's time zone.
async function showVisitMonths(page: Page, clientId: string) {
  const { from, to } = await one<{ from: string; to: string }>(
    `select date_trunc('month', min(a.starts_at at time zone s.timezone))::date::text as "from",
            (date_trunc('month', max(a.starts_at at time zone s.timezone)) + interval '1 month - 1 day')::date::text as "to"
       from public.appointments a join public.studios s on s.id = a.studio_id where a.studio_id = $1 and a.client_id = $2`,
    [studioId, clientId],
  );
  const fromDate = page.getByLabel("From", { exact: true });
  // A choice made before the page is interactive is not heard.
  await expect(async () => {
    await page.getByLabel("Reporting period").selectOption("custom");
    await expect(fromDate).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: T });
  await fromDate.fill(from);
  await page.getByLabel("To", { exact: true }).fill(to);
}

async function addService(page: Page, name: string, modality: string, price: string) {
  await page.getByRole("button", { name: "+ Add service", exact: true }).click();
  const form = page.getByRole("form", { name: "New service" });
  await form.getByLabel(/^Service name/).fill(name);
  await form.getByRole("radio", { name: "Public", exact: true }).check();
  await form.getByLabel(/^Price/).fill(price);
  await form.getByLabel("Modality").selectOption(modality);
  await form.getByRole("button", { name: "Add service", exact: true }).click();
  await expect(page.getByTestId("service-menu-notice")).toHaveText(`Added ${name} to your booking menu.`, { timeout: T });
}

// The month view offers only days with an open time, so the walk does not depend on the day it runs on.
async function pickFirstTime(page: Page): Promise<{ clock: string; half: string }> {
  await page.getByRole("button", { name: "Month", exact: true }).click();
  const openDays = page.locator('button[role="gridcell"]:enabled');
  const noneThisMonth = page.getByText("No times are open this month. Try the next month.");
  await expect(openDays.or(noneThisMonth).first()).toBeVisible({ timeout: T });
  if ((await openDays.count()) === 0) await page.getByRole("button", { name: "Next month" }).click();
  await openDays.first().click({ timeout: T });
  const time = page.getByRole("group", { name: "Available times" }).getByRole("button").first();
  await expect(time).toBeVisible({ timeout: T });
  const [, clock, half] = /^(\d{1,2}:\d{2})\s*([AP]M)$/.exec((await time.innerText()).trim())!;
  await time.click();
  await expect(time).toHaveAttribute("aria-pressed", "true");
  return { clock, half };
}

async function answerIntake(page: Page, finished: () => boolean | Promise<boolean>, next: () => Promise<void>) {
  for (let attempt = 0; attempt < 40 && !(await finished()); attempt += 1) {
    for (const input of await page.locator("input[type=text]:visible, input:not([type]):visible, textarea:visible").all()) {
      if ((await input.inputValue()) === "") {
        const id = (await input.getAttribute("id")) ?? "";
        await input.fill(id.includes("email") ? CLIENT_EMAIL : "E2E answer");
      }
    }
    for (const input of await page.locator("input[type=date]:visible").all()) {
      if ((await input.inputValue()) === "") await input.fill("1990-01-01");
    }
    await next();
    await page.waitForTimeout(400);
    for (const alert of await page.getByRole("alert").all()) {
      const question = alert.locator("..");
      const no = question.getByRole("button", { name: /^No$/ });
      const box = question.locator("input[type=checkbox]");
      const option = question.getByRole("button").first();
      if ((await no.count()) > 0) await no.first().click();
      else if ((await box.count()) > 0) await box.first().check();
      else if ((await option.count()) > 0) await option.click();
    }
  }
}

type FirstBooking = { clientId: string; firstVisit: string };

// The booking steps: the time is reserved first and booked only after the intake and the consent form.
async function bookFirstVisitWithSteps(page: Page): Promise<FirstBooking> {
  const mail = markResendLedger();
  await expect(page.getByRole("radio", { name: new RegExp(CONSULTATION) }), "a first visit is a consultation").toBeChecked();
  const { clock, half } = await pickFirstTime(page);
  await page.getByLabel(/^Full name/).fill(CLIENT_NAME);
  await page.getByLabel(/^Email/).fill(CLIENT_EMAIL);
  await page.getByLabel(/^Phone/).fill("+1 555 555 0123");
  await page.getByRole("button", { name: "Continue to intake" }).click();
  await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: T });
  const clientId = (await getClientIdByEmail(studioId, CLIENT_EMAIL)) ?? "";
  expect(await visits(clientId), "a reserved time is not a booking yet").toEqual([]);

  const review = page.getByRole("heading", { name: "Review & sign" });
  await answerIntake(page, () => review.isVisible(), async () => {
    await page.getByRole("button", { name: /^continue( to review)?$/i }).click();
    await expect(page.getByRole("button", { name: "Saving..." })).toHaveCount(0, { timeout: T });
  });
  await expect(review).toBeVisible({ timeout: T });
  await page.getByRole("checkbox", { name: `I agree to “${CONSENT}”.` }).check();
  await page.getByLabel("Type your name to sign").fill(CLIENT_NAME);
  await page.getByRole("button", { name: "Confirm appointment" }).click();
  await expect(page.getByRole("heading", { name: "You're booked." })).toBeVisible({ timeout: T });
  await expect.poll(async () => (await ledgerFor(mail, CLIENT_EMAIL)).length, { timeout: T, message: "the client is emailed about the booking" }).toBeGreaterThan(0);

  const booked = await visits(clientId);
  expect(booked.map((v) => v.status)).toEqual(["confirmed"]);
  const intake = await one<{ status: string }>(
    "select status from public.client_intake_forms where studio_id = $1 and client_id = $2 and deleted_at is null", [studioId, clientId]);
  expect(intake.status).toBe("submitted");
  const signed = await adminQuery(
    "select template_title_snapshot as title, signature_name from public.client_consent_signatures where studio_id = $1 and client_id = $2", [studioId, clientId]);
  expect(signed.rows).toEqual([{ title: CONSENT, signature_name: CLIENT_NAME }]);

  await page.getByRole("link", { name: "Manage appointment" }).click();
  await expect(page).toHaveURL(/\/manage\//, { timeout: T });
  await expect(page.getByText(new RegExp(`${clock}\\s${half}\\sE[SD]T`)).first(), "the studio's time, not the phone's").toBeVisible({ timeout: T });
  return { clientId, firstVisit: booked[0].id };
}

// The earlier form: the visit is booked at once and the intake with its consent form follows from an emailed link.
async function bookFirstVisitWithEarlierForm(page: Page): Promise<FirstBooking> {
  const mail = markResendLedger();
  const slots = page.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ });
  const next = page.getByRole("button", { name: /^next available( day)?$/i });
  await expect(slots.or(next).first()).toBeVisible({ timeout: T });
  if ((await slots.count()) === 0) await next.click();
  await expect(slots.first()).toBeVisible({ timeout: T });
  const [clock, half] = (await slots.first().innerText()).trim().split(" ");
  await slots.first().click();
  await page.getByLabel(/your name/i).fill(CLIENT_NAME);
  await page.getByLabel(/^email/i).fill(CLIENT_EMAIL);
  await page.getByLabel(/phone/i).fill("+1 555 555 0123");
  await page.getByRole("button", { name: /book appointment/i }).click();
  await expect(page.getByRole("heading", { name: /your appointment is booked/i })).toBeVisible({ timeout: T });
  expect((await ledgerFor(mail, CLIENT_EMAIL)).length, "the client is emailed about the booking").toBeGreaterThan(0);

  const clientId = (await getClientIdByEmail(studioId, CLIENT_EMAIL)) ?? "";
  const booked = await visits(clientId);
  expect(booked.map((v) => v.status)).toEqual(["confirmed"]);
  const manage = await page.locator('a[href*="/manage/"]').first().getAttribute("href");
  await page.goto(manage!);
  await expect(page.getByText(new RegExp(`${clock}\\s${half}\\sE[SD]T`)).first()).toBeVisible({ timeout: T });

  const token = await getIntakeTokenForClient(studioId, CLIENT_EMAIL);
  expect(token, "the booking opened an intake").toBeTruthy();
  await page.goto(`/intake/${token}`);
  await expect(page.getByText(/intake/i).first()).toBeVisible();
  await answerIntake(page, () => page.url().includes("thank-you"), async () => {
    const consent = page.getByTestId("intake-consent-agree");
    if ((await consent.count()) > 0) await consent.first().check();
    await page.getByRole("button", { name: /submit intake|next|continue/i }).first().click();
  });
  await expect(page).toHaveURL(/thank-you/, { timeout: T });
  const intake = await one<{ status: string; responses: unknown }>(
    "select status, responses from public.client_intake_forms where studio_id = $1 and client_id = $2", [studioId, clientId]);
  expect(intake.status).toBe("submitted");
  expect(JSON.stringify(intake.responses)).toContain(CONSENT);
  return { clientId, firstVisit: booked[0].id };
}

async function bookNextVisitWithSteps(page: Page, treatmentId: string) {
  await expect(page).toHaveURL(new RegExp(`/book/${SLUG}/visit$`), { timeout: T });
  // The price line appears once the page works; a treatment chosen before that can be lost.
  await expect(page.getByText(/before tax · \$0 due today$/)).toBeVisible({ timeout: T });
  await page.getByRole("combobox", { name: /^Treatment/ }).selectOption(treatmentId);
  await expect(page.getByText("$90 before tax · $0 due today", { exact: true }), "the page now books the chosen treatment").toBeVisible({ timeout: T });
  const time = page.locator("button[aria-pressed]").filter({ hasText: /\d:\d\d/ }).first();
  await expect(time).toBeVisible({ timeout: T });
  await time.click();
  await page.getByRole("button", { name: "Reserve this time" }).click();
  await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: T });
  await page.getByLabel(/My health information is accurate/).check();
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByRole("heading", { name: "You're booked." })).toBeVisible({ timeout: T });
}

async function bookNextVisitWithEarlierForm(page: Page, treatmentId: string) {
  await page.getByTestId("portal-rebook-service").selectOption(treatmentId);
  const slot = page.getByTestId("portal-rebook-slot");
  await expect(slot.or(page.getByTestId("portal-rebook-no-slots")).first()).toBeVisible({ timeout: T });
  if ((await slot.count()) === 0) await page.getByTestId("portal-rebook-next-available").click();
  await slot.first().click();
  await page.getByTestId("portal-rebook-submit").click();
  await expect(page.getByTestId("portal-rebook-confirmed")).toBeVisible({ timeout: T });
}

async function openCheckout(page: Page) {
  const root = page.getByTestId("charting-view-root");
  await expect(root).toBeVisible({ timeout: T });
  if ((await root.getAttribute("data-charting-view")) !== "new") await page.getByTestId("charting-view-toggle").click();
  await expect(root).toHaveAttribute("data-charting-view", "new", { timeout: T });
  await page.getByRole("button", { name: "Checkout", exact: true }).first().click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible({ timeout: T });
  return dialog;
}

// SETUP: what a finished Stripe connection and a client's saved card leave in the database, on the fake lane's test account.
async function saveCard(clientId: string) {
  await adminQuery(
    `insert into public.studio_payment_settings
       (studio_id, stripe_account_id, stripe_account_status, stripe_charges_enabled, stripe_payouts_enabled, stripe_livemode)
     values ($1, $2, 'enabled', true, true, false)`,
    [studioId, ACCOUNT],
  );
  await adminQuery(
    `insert into public.client_stripe_customers (client_id, studio_id, stripe_account_id, stripe_livemode, stripe_customer_id)
     values ($1, $2, $3, false, $4)`,
    [clientId, studioId, ACCOUNT, `cus_test_e2e_${run}`],
  );
  const template = await one<{ id: string }>(
    `insert into public.consent_form_templates (studio_id, title, body, form_type, version, status, is_live)
     values ($1, 'Card authorization', 'Synthetic card authorization', 'card_authorization', 1, 'active', true) returning id`,
    [studioId],
  );
  const signature = await one<{ id: string }>(
    `insert into public.client_consent_signatures
       (studio_id, client_id, template_id, template_title_snapshot, template_body_snapshot, template_version, template_hash, signature_name)
     values ($1, $2, $3, 'Card authorization', 'Synthetic card authorization', 1, $4, $5) returning id`,
    [studioId, clientId, template.id, `hash_${run}`, CLIENT_NAME],
  );
  await adminQuery(
    `insert into public.client_payment_methods
       (studio_id, client_id, stripe_account_id, stripe_livemode, stripe_customer_id, stripe_payment_method_id, stripe_setup_intent_id,
        brand, last4, exp_month, exp_year, status, card_authorization_signature_id)
     values ($1, $2, $3, false, $4, $5, $6, 'visa', '4242', 12, 2035, 'active', $7)`,
    [studioId, clientId, ACCOUNT, `cus_test_e2e_${run}`, `pm_test_e2e_${run}`, `seti_test_e2e_${run}`, signature.id],
  );
}

test.beforeEach(() => {
  newNames();
  outside.length = 0;
  resetFakeStripeLedger();
  clearFakeStripeOutcome();
});
test.afterEach(async () => {
  if (studioId) await cleanupPaymentScenario(studioId).catch(() => undefined);
  cleanupFakeStripeLedger();
});
test.afterAll(async () => { await closePool(); });

for (const steps of [true, false]) test(`a new studio goes from sign-up to a repeat client and money in the books, ${steps ? "with the booking steps" : "with the earlier booking form"}`, async ({ browser }) => {
  test.setTimeout(360_000);
  const operator = await openContext(browser);
  const owner = await openContext(browser);
  // The client's phone is three hours behind the studio, so a time shown in the wrong zone is visible.
  const client = await openContext(browser, { timezoneId: "America/Los_Angeles" });
  let sharedLink = "";
  let clientId = "";
  let firstVisit = "";
  let secondVisit = "";
  let treatmentId = "";

  await test.step("the studio is created with its country, and its owner is invited", async () => {
    const { email } = await seedOperatorAuthUser();
    await signInAnywhere(operator.page, email);
    await operator.page.goto("/admin/studios/new");
    await fillOfferUpToReview(operator.page, { name: STUDIO, slug: SLUG, ownerEmail: OWNER_EMAIL, country: "CA", region: "ON", timezone: "America/Toronto", plan: "solo", arrangement: "complimentary" });
    await operator.page.getByRole("button", { name: "Create studio and send invitation" }).click();
    await operator.page.waitForURL(/\/admin\/studios\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    expect(await studioBySlug(SLUG)).toMatchObject({ country: "CA", currency: "cad", timezone: "America/Toronto" });
    const created = await one<{ id: string; steps: boolean }>("select id, booking_steps_v6_enabled as steps from public.studios where slug = $1", [SLUG]);
    studioId = created.id;
    expect(created.steps, "a new studio starts with the booking steps").toBe(true);
    // SETUP: the earlier booking form is chosen for this one studio.
    if (!steps) await adminQuery("update public.studios set booking_steps_v6_enabled = false where id = $1", [studioId]);
  });

  await test.step("the owner signs in, accepts and lands in their studio", async () => {
    await signInAnywhere(owner.page, OWNER_EMAIL);
    await owner.page.waitForURL(/\/accept-invitation/, { timeout: 30_000 });
    await expect(owner.page.getByText(STUDIO).first()).toBeVisible();
    await owner.page.getByLabel(/I accept this agreement/).check();
    await owner.page.getByRole("button", { name: "Accept and open my studio" }).click();
    await owner.page.waitForURL(/\/dashboard/, { timeout: 30_000 });
  });

  await test.step("the owner adds services, hours and a live consent form", async () => {
    const page = owner.page;
    await page.goto("/settings/services");
    await addService(page, CONSULTATION, "consultation", "40.00");
    await addService(page, TREATMENT, "electrolysis", "90.00");
    treatmentId = (await one<{ id: string }>("select id from public.services where studio_id = $1 and name = $2", [studioId, TREATMENT])).id;

    await page.goto("/settings/availability");
    await page.getByRole("button", { name: /Weekdays 10/ }).click();
    await page.getByRole("button", { name: /^Replace$/ }).click();
    await expect
      .poll(async () => (await getStudioWeeklyDefaults(studioId)).filter((d) => d.is_open).map((d) => d.day_of_week), { timeout: T })
      .toEqual([1, 2, 3, 4, 5]);

    await page.goto("/settings/consent");
    await page.getByRole("button", { name: "+ New consent form" }).click();
    await page.getByPlaceholder("e.g. Treatment consent").fill(CONSENT);
    await page.getByPlaceholder(/^Paste the full consent text/).fill("Synthetic consent wording for a local browser test.");
    await page.getByRole("button", { name: "Create form", exact: true }).click();
    await page.getByRole("button", { name: "Make active", exact: true }).click();
    await page.getByRole("button", { name: "Make live in client portal", exact: true }).click();
    await expect(page.getByRole("button", { name: "Hide from client portal", exact: true })).toBeVisible({ timeout: T });
  });

  await test.step("the owner copies the booking link", async () => {
    await owner.page.goto("/settings/booking/link");
    const shown = await owner.page.getByRole("textbox", { name: "Booking link" }).inputValue();
    expect(shown).toMatch(new RegExp(`/book/${SLUG}$`));
    sharedLink = `http://${shown}`;
  });

  await test.step("a new client books from that link, answers the intake and agrees to the consent form", async () => {
    const page = client.page;
    await page.goto(sharedLink);
    await expect(page.getByText(STUDIO).first()).toBeVisible();
    await page.getByRole("button", { name: /new client/i }).click();
    ({ clientId, firstVisit } = await (steps ? bookFirstVisitWithSteps : bookFirstVisitWithEarlierForm)(page));
  });

  await test.step("the practitioner opens the visit, charts it and takes cash", async () => {
    const page = owner.page;
    await visitHappened(firstVisit, "100 minutes", "70 minutes");
    await page.goto(`/calendar/${firstVisit}`);
    await expect(page.getByText(CLIENT_NAME).first()).toBeVisible({ timeout: T });
    await expect(page.getByRole("link", { name: "+ Chart session" })).toHaveAttribute("href", new RegExp(`${clientId}/sessions/new\\?appointment_id=${firstVisit}$`));
    await chartOneBlock(page, clientId, firstVisit, `J-LOT-${run}`);
    const dialog = await openCheckout(page);
    await dialog.getByRole("button", { name: "Cash", exact: true }).click();
    await dialog.getByRole("button", { name: "Record $40.00 CAD", exact: true }).click();
    await expect
      .poll(async () => (await adminQuery(
        "select method, amount_cents from public.appointment_settlements where appointment_id = $1 and superseded_at is null", [firstVisit])).rows, { timeout: T })
      .toEqual([{ method: "paid_cash", amount_cents: 4000 }]);
    expect((await visits(clientId))[0].status).toBe("completed");
  });

  await test.step("the client returns through the portal and books the next visit", async () => {
    const page = client.page;
    const mail = markResendLedger();
    await page.goto(`/portal/login?studio=${SLUG}`);
    await page.getByLabel("Email").fill(CLIENT_EMAIL);
    await page.getByRole("button", { name: "Send secure link" }).click();
    await expect(page.getByRole("status")).toContainText("we sent a secure link", { timeout: T });
    await expect
      .poll(async () => (await ledgerFor(mail, CLIENT_EMAIL)).filter((m) => m.subject.includes("sign-in link")).length, { timeout: T, message: "one sign-in email reaches the client" })
      .toBe(1);

    // SETUP: a second link with a known token stands in for the emailed one.
    const raw = randomBytes(32).toString("base64url");
    await one(
      `insert into public.client_portal_magic_links (studio_id, client_id, email_normalized, token_hash, expires_at)
       select studio_id, id, normalized_email, $3, now() + interval '1 hour' from public.clients where studio_id = $1 and id = $2 returning id`,
      [studioId, clientId, createHash("sha256").update(raw).digest("hex")],
    );
    await page.goto(`/portal/verify/${raw}`);
    await page.getByRole("button", { name: /continue to portal/i }).click();
    await expect.poll(() => new URL(page.url()).pathname, { timeout: T }).toBe("/portal");

    await page.getByRole("link", { name: "Book a visit" }).first().click();
    await (steps ? bookNextVisitWithSteps : bookNextVisitWithEarlierForm)(page, treatmentId);
    const booked = await visits(clientId);
    expect(booked.map((v) => v.status)).toEqual(["completed", "confirmed"]);
    expect(booked[1].service_id).toBe(treatmentId);
    secondVisit = booked[1].id;
  });

  await test.step("the repeat visit is paid with the saved card and the client is sent a receipt", async () => {
    const page = owner.page;
    await saveCard(clientId);
    await visitHappened(secondVisit, "45 minutes", "15 minutes");
    const mail = markResendLedger();
    await page.goto(`/clients/${clientId}/sessions/new?appointment_id=${secondVisit}`);
    await page.getByRole("button", { name: /electrolysis/i }).click();
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/, { timeout: T });
    const sessionId = /sessions\/([0-9a-f-]{36})/.exec(page.url())![1];
    const dialog = await openCheckout(page);
    await dialog.getByRole("button", { name: "Card", exact: true }).click();
    await dialog.getByRole("button", { name: "Continue to card · $90.00 CAD", exact: true }).click();
    const modal = page.getByTestId("quick-checkout-modal");
    await modal.getByRole("button", { name: /^review card charge$/i }).click({ timeout: 30_000 });
    const runCharge = modal.getByRole("button", { name: /^run charge$/i });
    await expect(runCharge).toBeVisible({ timeout: T });
    const [prepared] = await getSessionPaymentAttemptRows(sessionId);
    configureFakeStripeOutcome(idempotencySelectorForAttempt(prepared.id), "success");
    await runCharge.click();
    await modal.getByRole("button", { name: "Confirm card charge · $90.00 CAD", exact: true }).click();
    await expect(modal.getByTestId("payment-summary-paid")).toContainText("$90.00", { timeout: 30_000 });
    expect((await getSessionPaymentAttemptRows(sessionId)).map((a) => a.status)).toEqual(["succeeded"]);
    expect(countEffectsForAccount(ACCOUNT), "one card charge").toBe(1);
    await expect
      .poll(async () => (await one<{ receipt_status: string | null }>("select receipt_status from public.payment_charge_attempts where id = $1", [prepared.id])).receipt_status, { timeout: T })
      .toBe("sent");
    expect((await ledgerFor(mail, CLIENT_EMAIL)).map((m) => m.mode)).toContain("success");
    await page.goto(`/clients/${clientId}/receipts/${prepared.id}`);
    await expect(page.getByTestId("payment-receipt")).toContainText(STUDIO, { timeout: T });
    await expect(page.getByTestId("payment-receipt-rows")).toContainText("$90.00 CAD");
  });

  await test.step("the owner sees the cash and the card in Books", async () => {
    const page = owner.page;
    const moneyIn = page.getByRole("button", { name: /^Money in/ }).first();
    await page.goto("/financials/books");
    await expect(page.getByText(/Amounts in CAD/)).toBeVisible({ timeout: T });
    await showVisitMonths(page, clientId);
    await expect(moneyIn, "a Stripe test payment is not income").toContainText("$40.00");
    // SETUP: the same card payment, as a live one.
    await adminQuery("update public.payment_charge_attempts set stripe_livemode = true where studio_id = $1", [studioId]);
    await page.reload();
    await showVisitMonths(page, clientId);
    await expect(moneyIn).toContainText("$130.00", { timeout: T });
  });

  // The booking and portal pages ask for Stripe's browser script as they load; openContext refuses it like any outside request.
  expect(outside.filter((host) => host !== "js.stripe.com" && /stripe|resend|twilio/.test(host)), "no browser asked a provider for anything else").toEqual([]);
  for (const { context } of [operator, owner, client]) await context.close();
});
