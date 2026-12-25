import { randomUUID } from "node:crypto";
import { test, expect, type Browser, type Page } from "@playwright/test";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash-core";
import { displayTextNumber } from "@/lib/sms/texting-overview";
import { ACCEPTED_PLAN_SQL, HERE_BEFORE_SQL, OPEN_CANADA_SQL } from "@/tests/fixtures/shared-texting-sql";
import { seedE2eStudio, seedNoStudioAuthUser, seedOperatorAuthUser, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { onKappaBuild } from "./helpers/kappa-build";
import { expectNoAdministratorActed } from "./helpers/kappa-texting-walk";
import { listMessageIds, waitForEmailCode, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN, E2E_WEB_SERVER_ENV } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { bookWithTexts, letStudioText, liveSenders, OLDER_WORDS, setStudioCountry, TEXTING_SETUP as SETUP } from "./helpers/texting";
import { markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

type Studio = { studioId: string; slug: string; studioName: string };
type Client = { name: string; email: string; phone: string };

const AREAS = ["204", "250", "306", "403", "416", "418", "506", "514", "604", "613", "647", "705", "780", "819", "902"];
/** Ends in 0150, which the stand-in for Twilio accepts; the test site accepts every number but one that ends in 0199. */
const newClient = (last4 = "0150", area = AREAS[Math.floor(Math.random() * AREAS.length)]): Client => {
  const tag = randomUUID().slice(0, 8);
  return { name: `Client ${tag}`, email: `success+client-${tag}@harness.local`, phone: `+1${area}555${last4}` };
};

const SIGNUP_OPEN = process.env.HONE_SELF_SERVE_CHECKOUT_ENABLED === "true";

async function signUpWithCode(page: Page): Promise<string> {
  const email = `owner-${randomUUID().slice(0, 8)}@harness.local`;
  await page.goto("/signup?plan=studio");
  await page.getByLabel("Email address").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: "Send me a code" }).click();
  await page.getByLabel("Email code").fill(await waitForEmailCode(email, seen));
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  return email;
}

async function signInByLink(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  await page.goto(await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen }));
}

/**
 * A stranger signs up on the public page and proves the address with the code from the email, as an owner does. Where the server under test keeps
 * that page closed, the address is proved with the link from the sign-in email. The purchase then goes through the two commands that the checkout
 * page and Stripe's paid invoice call; paying on Stripe's own page is paid-signup-purchase.spec.ts.
 */
async function signUpAndPay(page: Page): Promise<Studio> {
  const email = SIGNUP_OPEN ? await signUpWithCode(page) : (await seedNoStudioAuthUser()).email;
  if (!SIGNUP_OPEN) await signInByLink(page, email);
  await page.waitForURL(/\/no-access/, { timeout: 30_000 });
  const studioName = `Maple Room ${randomUUID().slice(0, 8)}`;
  const [{ id: userId }] = await sql<{ id: string }>("select id::text as id from auth.users where lower(email) = lower($1)", [email]);
  const [{ attempt }] = await sql<{ attempt: { id: string; state: string } }>("select public.claim_hone_signup($1, 'studio', $2, 'Example Owner', 'CA') as attempt", [userId, studioName]);
  expect(attempt.state).toBe("open");
  const n = randomUUID();
  const [{ result }] = await sql<{ result: string }>(
    "select public.apply_hone_billing_invoice($1, $2, $3, 'studio', $4, $5, $6, 'initial_paid', now()) as result",
    [`evt_${n}`, attempt.id, userId, `cus_${n}`, `sub_${n}`, `in_${n}`],
  );
  expect(result).toBe("provisioned");
  const [studio] = await sql<{ id: string; slug: string; name: string }>("select s.id::text as id, s.slug, s.name from public.studios s join public.hone_signup_attempts a on a.studio_id = s.id where a.id = $1", [attempt.id]);
  return { studioId: studio!.id, slug: studio!.slug, studioName: studio!.name };
}

/** What the owner enters in setup so that clients can book. Their own steps are onboarding.spec.ts. */
async function openForBookings(studioId: string): Promise<void> {
  await sql("delete from public.studio_availability_default where studio_id = $1", [studioId]);
  await sql("insert into public.studio_availability_default (studio_id, day_of_week, is_open, open_time, close_time) select $1, d, true, '06:00', '22:00' from generate_series(0, 6) d", [studioId]);
  await sql("insert into public.services (studio_id, name, modality, default_duration_minutes, price_cents, active) values ($1, 'Consultation', 'consultation', 30, 0, true)", [studioId]);
  await sql("update public.studios set booking_steps_v6_enabled = false where id = $1", [studioId]);
}

const texts = (studioId: string) =>
  sql<{ status: string }>("select status from public.sms_outbound_messages where studio_id = $1 and purpose = 'appointment_confirmation' order by created_at", [studioId]);
const accepted = async (studioId: string) => (await texts(studioId)).filter((row) => row.status === "accepted").length;
const switches = (studioId: string) =>
  sql("select send_confirmation_sms as confirmation, send_24h_sms_reminders as day, send_2h_sms_reminders as hours from public.studios where id = $1", [studioId]);

async function inOwnWindow<T>(browser: Browser, act: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext();
  try {
    return await act(await context.newPage());
  } finally {
    await context.close();
  }
}

/** A STOP as Hone records it. The words, the signature and the route are twilio-inbound-stop-start.test.ts; the owner's own walk is kappa-texting-setup.spec.ts. */
async function stopFrom(phone: string): Promise<void> {
  const hashed = ledgerPhoneArgs(phone, E2E_WEB_SERVER_ENV);
  if (!hashed.ok) throw new Error(hashed.reason);
  const { p_phone_hashes: hashes, p_active_key_id: active, p_key_ids: keys } = hashed.args;
  const [row] = await sql<{ result: string }>("select public.record_sms_keyword($1, $2, 'stop', $3, $4::jsonb, $5, $6::text[]) as result", [E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER, phone, `SM${randomUUID().replace(/-/g, "")}`, JSON.stringify(hashes), active, keys]);
  expect(row!.result).toBe("recorded");
}

async function setPause(studioId: string, pause: boolean): Promise<void> {
  const [row] = await sql<{ result: string }>("select public.set_studio_sms_pause($1, $2, 'e2e-operator', 'synthetic pause of a browser test') as result", [studioId, pause]);
  expect(row!.result).toBe(pause ? "paused" : "resumed");
}

test("a new Canadian studio signs up, pays, a client agrees to texts and books, and the first confirmation text goes out, with nobody at Hone", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await sql(OPEN_CANADA_SQL);
  const studio = await signUpAndPay(page);
  expect(await switches(studio.studioId), "on from the first moment, the 2-hour reminder is the owner's choice").toEqual([{ confirmation: true, day: true, hours: false }]);
  await openForBookings(studio.studioId);
  await page.goto(SETUP);
  const settings = page.getByTestId("texting-settings");
  await expect(settings, "no request, no form, no waiting").toBeVisible();
  await expect(page.getByTestId("turn-on-texts")).toHaveCount(0);

  const egress = markTwilioEgress();
  const client = newClient();
  await inOwnWindow(browser, (their) => bookWithTexts(their, studio, client));
  expect(await texts(studio.studioId)).toEqual([{ status: "accepted" }]);
  expect(await sql("select parts > 0 as counted from public.studio_shared_texting_days where studio_id = $1", [studio.studioId])).toEqual([{ counted: true }]);

  if (onKappaBuild) {
    expect(readTwilioEgress(egress), "the test site never asks Twilio for anything").toEqual([]);
    await page.goto("/notifications");
    await page.getByText(`Practice text to ${displayTextNumber(client.phone)}`).first().click();
    await expect(page.getByText(new RegExp(`^${studio.studioName}`)), "the owner reads the very text, and it starts with the studio's name").toBeVisible();
  } else {
    expect(readTwilioEgress(egress).filter((r) => /\/Messages\.json$/.test(r.path ?? ""))).toHaveLength(1);
  }
  expect(await liveSenders(studio.studioId), "it is Hone's shared number").toEqual([]);
  await expectNoAdministratorActed(studio.studioId);

  await page.goto(SETUP);
  await settings.getByRole("button", { name: "Booking confirmations" }).click();
  await expect.poll(() => switches(studio.studioId), "the owner's own switch").toEqual([{ confirmation: false, day: true, hours: false }]);
  await inOwnWindow(browser, (their) => bookWithTexts(their, studio, newClient()));
  expect(await accepted(studio.studioId), "switched off by the owner: no further text").toBe(1);
});

test("the step by step booking page sends the same first text", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await sql(OPEN_CANADA_SQL);
  const studio = await inOwnWindow(browser, signUpAndPay);
  await openForBookings(studio.studioId);
  await sql("update public.studios set booking_steps_v6_enabled = true where id = $1", [studio.studioId]);
  const client = newClient();
  await page.goto(`/book/${studio.slug}`);
  await page.getByRole("button", { name: /new client/i }).click();
  await page.getByRole("button", { name: /^\d{1,2}:\d{2}\s*[AP]M$/i }).first().click({ timeout: 20_000 });
  await page.locator("#first-visit-name").fill(client.name);
  await page.locator("#first-visit-email").fill(client.email);
  await page.locator("#first-visit-phone").fill(client.phone);
  await page.getByRole("button", { name: "Continue to intake" }).click();
  await expect(page).toHaveURL(/\/visit\/finish\?hold=/, { timeout: 20_000 });
  // The health questions are portal-v6-booking-steps.spec.ts.
  await sql("insert into public.client_intake_forms (studio_id, client_id, status, submitted_at) select studio_id, id, 'submitted', now() from public.clients where studio_id = $1", [studio.studioId]);
  await page.reload();
  await page.getByRole("checkbox", { name: OLDER_WORDS }).check();
  await page.getByLabel(/My health information is accurate/).check();
  await page.getByRole("button", { name: "Confirm appointment" }).click();
  await expect(page.getByRole("heading", { name: "You're booked." })).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => texts(studio.studioId)).toEqual([{ status: "accepted" }]);
});

test.describe("when the text can't go, the email does", () => {
  // The booking page has no box while texts are paused; a client who agreed before is in sms-shared-number-reminders.db.test.ts.
  type Case = { name: string; client: () => Client; words: RegExp | null; arrange?: (studio: Studio, client: Client) => Promise<unknown> };
  const cases: Case[] = [
    { name: "Hone paused the studio's texts", client: newClient, words: null, arrange: (s) => setPause(s.studioId, true) },
    { name: "the client sent STOP to the shared number", client: newClient, words: OLDER_WORDS, arrange: (_s, client) => stopFrom(client.phone) },
    { name: "the client has a US phone", client: () => newClient("0150", "212"), words: OLDER_WORDS },
    { name: "the carrier fails", client: () => newClient("0199"), words: OLDER_WORDS },
  ];
  for (const { name, client: make, words, arrange } of cases) {
    test(name, async ({ browser }) => {
      test.setTimeout(120_000);
      await sql(OPEN_CANADA_SQL);
      const studio = await inOwnWindow(browser, signUpAndPay);
      await openForBookings(studio.studioId);
      const client = make();
      await arrange?.(studio, client);
      const mark = markResendLedger();
      await inOwnWindow(browser, (their) => bookWithTexts(their, studio, client, words));
      expect(await accepted(studio.studioId), "no text").toBe(0);
      await expect.poll(() => readResendLedger(mark, { to: client.email }).length, "the confirmation email").toBeGreaterThanOrEqual(1);
    });
  }
});

test("a studio that was here before the opening stays silent until its owner presses one button", async ({ page }) => {
  const s = await seedE2eStudio(undefined, { booking: "legacy" });
  await sql(OPEN_CANADA_SQL);
  await sql(HERE_BEFORE_SQL, [s.studioId]);
  await setStudioCountry(s.studioId, "CA");
  await sql(ACCEPTED_PLAN_SQL, [s.studioId]);
  const before = await switches(s.studioId);
  await loginAsOwner(page, s);
  for (const place of ["/getting-started", "/settings", SETUP]) {
    await page.goto(place);
    await expect(page.getByTestId("turn-on-texts"), place).toBeVisible();
  }
  expect(await switches(s.studioId), "looking changes nothing").toEqual(before);
  await page.getByRole("button", { name: "Turn on texts" }).click();
  await expect(page.getByTestId("texting-settings")).toBeVisible({ timeout: 20_000 });
  expect(await switches(s.studioId)).toEqual([{ confirmation: true, day: true, hours: false }]);
  expect(await sql("select count(*)::int as n from public.studio_shared_texting_agreements where studio_id = $1", [s.studioId])).toEqual([{ n: 1 }]);
});

async function signInAsHoneAdmin(page: Page): Promise<void> {
  const { email } = await seedOperatorAuthUser();
  await signInByLink(page, email);
}

// The switch is one for the whole stack, so nothing else may text while this runs.
test("Hone closes and opens Canada with the number of studios said beforehand, and pauses one studio", { tag: "@exclusive" }, async ({ page, browser }) => {
  test.setTimeout(180_000);
  const s = await seedE2eStudio(undefined, { booking: "legacy" });
  await letStudioText(s);
  const [{ n }] = await sql<{ n: number }>("select public.shared_texting_count_if(true) as n");
  const studios = n === 1 ? "1 studio" : `${n} studios`;

  await signInAsHoneAdmin(page);
  await page.goto("/admin/texting");
  const canada = page.getByTestId("canada-switch");
  await expect(canada.getByText(`Stopping ends the texts of ${studios} at once. Their emails go on.`)).toBeVisible();
  await canada.getByRole("button", { name: "Stop texts in Canada" }).click();
  await expect(canada.getByRole("heading", { name: "Canada is closed" })).toBeVisible();
  expect(await sql("select state from public.shared_texting_state($1)", [s.studioId])).toEqual([{ state: "not_open" }]);
  await expect(canada.getByText(`${studios} ${n === 1 ? "starts" : "start"} texting again when you open it.`)).toBeVisible();
  await canada.getByRole("button", { name: "Open texting for Canada" }).click();
  await expect(canada.getByRole("heading", { name: "Canada is open" })).toBeVisible();

  await page.getByLabel(`Pause texts of ${s.studioName}`).click();
  const row = page.getByRole("row").filter({ hasText: s.studioName });
  await row.getByLabel("Reason").fill("Too many complaints");
  await row.getByRole("button", { name: "Pause texts" }).click();
  await expect.poll(() => sql("select state from public.shared_texting_state($1)", [s.studioId])).toEqual([{ state: "paused" }]);
  await inOwnWindow(browser, async (owner) => {
    await loginAsOwner(owner, s);
    await owner.goto(SETUP);
    await expect(owner.getByRole("heading", { name: "Texting is paused. Contact Hone support." })).toBeVisible();
    await owner.goto("/admin/texting");
    await expect(owner.getByTestId("canada-switch"), "a studio owner is not a Hone admin").toHaveCount(0);
  });
});
