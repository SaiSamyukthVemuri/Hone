import { createHmac, randomUUID } from "node:crypto";
import { test, expect, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { getCancellationToken, seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_APP_ORIGIN, E2E_WEB_SERVER_ENV } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { bookWithTexts, letStudioText } from "./helpers/texting";

/**
 * What a Canadian studio's texts do after the first confirmation, which canadian-texting.spec.ts proves: the delivery report, STOP and START
 * from the client's phone, a changed and a cancelled visit, a pause, and the waitlist. Nothing here buys a plan. Twilio is the stand-in of the
 * lane, so a report says what the test makes it say. The reminders need the scheduler's store, which this lane has not:
 * tests/db/canadian-texting-reminders.db.test.ts.
 */

const T = 30_000;
/** Each test has a phone of its own, because a STOP counts for the phone in the whole stack. 0150 is accepted by the stand-in. */
const PHONE = { report: "+12265550150", refused: "+12365550150", stop: "+12495550150", change: "+12895550150", pause: "+13435550150", waitlist: "+13655550150", waitlistStopped: "+14315550150" };

type Text = { id: string; status: string; sid: string | null; code: number | null };
const texts = (studioId: string, purpose = "appointment_confirmation") =>
  sql<Text>(
    "select id::text as id, status, provider_message_sid as sid, provider_error_code as code from public.sms_outbound_messages where studio_id = $1 and purpose = $2 order by created_at",
    [studioId, purpose],
  );
const statuses = async (studioId: string, purpose?: string) => (await texts(studioId, purpose)).map((t) => t.status);
const acceptedTexts = async (studioId: string) => (await statuses(studioId)).filter((s) => s === "accepted").length;

const newClient = (phone: string) => {
  const tag = randomUUID().slice(0, 8);
  return { name: `Client ${tag}`, email: `success+journey-${tag}@harness.local`, phone };
};

async function textingStudio(): Promise<E2eSeed> {
  const s = await seedE2eStudio(undefined, { booking: "legacy" });
  await letStudioText(s);
  return s;
}

async function book(browser: Browser, s: E2eSeed, client: ReturnType<typeof newClient>): Promise<string> {
  const context = await browser.newContext();
  try {
    await bookWithTexts(await context.newPage(), s, client);
  } finally {
    await context.close();
  }
  const [visit] = await sql<{ id: string }>(
    "select a.id::text as id from public.appointments a join public.clients c on c.id = a.client_id where a.studio_id = $1 and lower(c.email) = lower($2) and a.status = 'confirmed'",
    [s.studioId, client.email],
  );
  return visit!.id;
}

/** A request signed with the key of the account, as Twilio signs it. */
function fromTwilio(request: APIRequestContext, path: string, fields: Record<string, string>, key = E2E_WEB_SERVER_ENV.TWILIO_AUTH_TOKEN) {
  const url = `${E2E_APP_ORIGIN}${path}`;
  const form: Record<string, string> = { AccountSid: E2E_WEB_SERVER_ENV.TWILIO_ACCOUNT_SID, ...fields };
  const payload = Object.keys(form).sort().reduce((all, name) => all + name + form[name], url);
  return request.post(url, { form, headers: { "x-twilio-signature": createHmac("sha1", key).update(payload).digest("base64") } });
}
const newSid = () => `SM${randomUUID().replace(/-/g, "")}`;
const report = (request: APIRequestContext, text: Text, status: string, code?: string, key?: string) =>
  fromTwilio(request, `/api/twilio/message-status?m=${text.id}`, { From: E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER, MessageSid: text.sid!, MessageStatus: status, ...(code ? { ErrorCode: code } : {}) }, key);
const say = (request: APIRequestContext, phone: string, word: string, sid = newSid()) =>
  fromTwilio(request, "/api/twilio/inbound-sms", { Body: word, From: phone, MessageSid: sid, To: E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER });

// A test that breaks after its STOP must not leave a stopped phone to the next try on the same stack.
test.afterEach(async ({ request }) => {
  for (const phone of [PHONE.stop, PHONE.waitlistStopped]) await say(request, phone, "START");
});

/** A second move on the same day takes the other end of the day: the time the visit holds is offered too, and Hone refuses it. */
async function chooseAnotherTime(page: Page, studioId: string, appointmentId: string, end: "first" | "last" = "last"): Promise<string> {
  await page.goto(`/reschedule/${await getCancellationToken(studioId, appointmentId)}`);
  await expect(page.getByRole("heading", { name: "Reschedule appointment" })).toBeVisible();
  const date = page.locator('input[type="date"]');
  const slot = page.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ });
  // Two days on: the visit's own time is offered again on its own day.
  let day = new Date(`${await date.inputValue()}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 2);
  for (let tries = 0; ; tries += 1) {
    // A page that is still starting drops the first change, so the day is chosen again until the page names it.
    await expect(async () => {
      // The label includes the year outside the browser's current year. The input is a civil day.
      const currentYear = await page.evaluate(() => new Date().getFullYear());
      const named = `Available times for ${day.toLocaleDateString("en-US", {
        timeZone: "UTC",
        weekday: "long",
        month: "long",
        day: "numeric",
        year: day.getUTCFullYear() === currentYear ? undefined : "numeric",
      })}`;
      await date.fill(day.toISOString().slice(0, 10));
      await expect(page.getByText(named, { exact: true })).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: T });
    await expect(page.getByText(/Loading slots/)).toHaveCount(0);
    if ((await slot.count()) > 0) break;
    expect(tries, "a free time within eight days").toBeLessThan(8);
    day = new Date(day.getTime() + 86_400_000);
  }
  await slot[end]().click();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: /confirm new time/i }).click();
  await expect(page.getByText(/You.re rescheduled\./i)).toBeVisible({ timeout: T });
  const [next] = await sql<{ id: string }>("select id::text as id from public.appointments where rescheduled_from_appointment_id = $1", [appointmentId]);
  return next!.id;
}
/** Set after the booking, whose own page then has no box for it. The pages to change and to cancel ask for it. */
const setPolicy = (studioId: string) => sql("update public.studios set cancellation_policy_text = 'Please tell us 24 hours ahead.' where id = $1", [studioId]);

test("the delivery report reaches the text it belongs to, once, and only with Twilio's signature", async ({ browser, request }) => {
  const s = await textingStudio();
  await book(browser, s, newClient(PHONE.report));
  const [text] = await texts(s.studioId);
  expect(text).toMatchObject({ status: "accepted", code: null });
  expect(text!.sid).toMatch(/^SM[0-9a-f]{32}$/);

  expect((await report(request, text!, "delivered", undefined, "not-the-key-of-the-account")).status(), "somebody else's signature").toBe(403);
  expect(await statuses(s.studioId)).toEqual(["accepted"]);

  for (const status of ["sent", "delivered", "delivered", "sent"]) expect((await report(request, text!, status)).status(), status).toBe(200);
  expect(await statuses(s.studioId), "a late or a second report changes nothing").toEqual(["delivered"]);
});

test("a text that was not delivered is recorded with its reason, reported to Hone once, and shown to the studio's owner only", async ({ browser, page, request }) => {
  test.setTimeout(180_000);
  const s = await textingStudio();
  const visit = await book(browser, s, newClient(PHONE.refused));
  const [{ client: clientId }] = await sql<{ client: string }>("select client_id::text as client from public.appointments where id = $1", [visit]);
  const places = [`/calendar/${visit}`, `/clients/${clientId}`];
  const notice = (on: Page) => on.getByTestId("sms-delivery-notice");
  await loginAsOwner(page, s);
  await page.goto(places[0]!);
  await expect(page.getByRole("link", { name: "← Calendar" })).toBeVisible();
  await expect(notice(page), "nothing to say yet").toHaveCount(0);
  const [text] = await texts(s.studioId);
  for (let i = 0; i < 2; i += 1) expect((await report(request, text!, "undelivered", "30006")).status()).toBe(200);
  expect(await texts(s.studioId)).toEqual([{ ...text!, status: "undelivered", code: 30006 }]);
  const alerts = await sql<{ n: number }>("select count(*)::int as n from public.ops_alerts where event = 'sms_delivery_failed' and safe_details->>'sms_message_id' = $1", [text!.id]);
  expect(alerts[0]!.n, "one alert for two equal reports").toBe(1);

  for (const place of places) {
    await page.goto(place);
    await expect(notice(page), place).toHaveText("Texts can't reach this client's number. It may be a landline. Add a mobile number to text them.");
  }
  const member = await seedE2eMember(s);
  const context = await browser.newContext();
  try {
    const theirs = await context.newPage();
    await loginByMagicLink(theirs, member.email);
    await theirs.goto(places[0]!);
    await expect(theirs.getByRole("link", { name: "← Calendar" })).toBeVisible();
    await expect(notice(theirs), "a practitioner who does not own the studio").toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("STOP from the client's phone ends the texts, the visit and its email stay, and START brings the texts back", async ({ browser, request }) => {
  test.setTimeout(180_000);
  const s = await textingStudio();
  await book(browser, s, newClient(PHONE.stop));
  expect(await acceptedTexts(s.studioId)).toBe(1);

  const stop = newSid();
  expect((await say(request, PHONE.stop, "STOP", stop)).status()).toBe(200);
  const mail = markResendLedger();
  const second = newClient(PHONE.stop);
  await book(browser, s, second);
  expect(await acceptedTexts(s.studioId), "no text after STOP, also not after a new yes on the booking page").toBe(1);
  await expect.poll(() => readResendLedger(mail, { to: second.email }).length, "the email goes").toBeGreaterThanOrEqual(1);

  const start = await say(request, PHONE.stop, "START");
  expect(start.status()).toBe(200);
  expect(await start.text()).toContain("Texting is back on for appointment messages from this number.");
  expect((await say(request, PHONE.stop, "STOP", stop)).status(), "Twilio sends the old STOP once more, late").toBe(200);
  await book(browser, s, newClient(PHONE.stop));
  expect(await acceptedTexts(s.studioId), "the repeated STOP is the one that START already lifted").toBe(2);
});

test("a changed visit sends one text for its new time, and a cancelled visit sends none", async ({ browser, page }) => {
  test.setTimeout(180_000);
  const s = await textingStudio();
  const first = await book(browser, s, newClient(PHONE.change));
  await setPolicy(s.studioId);
  const second = await chooseAnotherTime(page, s.studioId, first);
  await expect.poll(() => sql("select appointment_id::text as visit, status from public.sms_outbound_messages where studio_id = $1 order by created_at", [s.studioId])).toEqual([
    { visit: first, status: "accepted" },
    { visit: second, status: "accepted" },
  ]);

  await page.goto(`/cancel/${await getCancellationToken(s.studioId, second)}`);
  await page.getByRole("checkbox", { name: /policy|policies|acknowledge/i }).check();
  await page.getByRole("button", { name: /cancel appointment/i }).click();
  await expect.poll(() => sql("select status from public.appointments where id = $1", [second])).toEqual([{ status: "cancelled" }]);
  await expect(page.getByText(/cancelled/i).first()).toBeVisible();
  expect(await sql("select count(*)::int as n from public.sms_outbound_messages where studio_id = $1", [s.studioId]), "no text about the cancellation").toEqual([{ n: 2 }]);
});

test("a pause holds the texts of a client who agreed before, and the texts go on after it", async ({ browser, page }) => {
  test.setTimeout(180_000);
  const s = await textingStudio();
  const pause = async (on: boolean) =>
    expect(await sql("select public.set_studio_sms_pause($1, $2, 'e2e-operator', 'synthetic pause of a browser test') as result", [s.studioId, on])).toEqual([{ result: on ? "paused" : "resumed" }]);
  const first = await book(browser, s, newClient(PHONE.pause));
  await setPolicy(s.studioId);
  await pause(true);
  const second = await chooseAnotherTime(page, s.studioId, first);
  expect(await acceptedTexts(s.studioId), "the visit moved, no text while paused").toBe(1);
  await pause(false);
  await chooseAnotherTime(page, s.studioId, second, "first");
  await expect.poll(() => acceptedTexts(s.studioId)).toBe(2);
});

async function joinWaitlist(browser: Browser, s: E2eSeed, person: ReturnType<typeof newClient>): Promise<void> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`/book/${s.slug}`);
    await page.getByRole("button", { name: /new client/i }).click();
    await expect(page.getByRole("heading", { name: /join the new-client waitlist/i })).toBeVisible({ timeout: T });
    await page.getByLabel(/^name/i).fill(person.name);
    await page.getByLabel(/^email/i).fill(person.email);
    const phone = page.getByLabel(/^phone/i);
    const yes = page.getByRole("radio", { name: /^yes$/i });
    const no = page.getByRole("radio", { name: /^no$/i });
    await phone.fill("+14165550158");
    await yes.check();
    await expect(yes).toBeChecked();
    await phone.fill(person.phone);
    await expect(yes).not.toBeChecked();
    await expect(no).not.toBeChecked();
    await yes.check();
    await expect(yes).toBeChecked();
    await page.getByRole("button", { name: /^join waitlist$/i }).click();
    await expect(page.getByRole("heading", { name: /you.re on the waitlist/i })).toBeVisible({ timeout: T });
  } finally {
    await context.close();
  }
}

async function invite(page: Page, name: string): Promise<void> {
  await page.goto("/settings/waitlist");
  const entry = page.locator("li[data-entry-id]").filter({ has: page.getByText(name, { exact: true }) });
  await expect(entry).toBeVisible({ timeout: T });
  const open = entry.getByTestId("row-invite").locator("> summary");
  if (!(await open.isVisible())) await entry.getByTestId("waitlist-entry-details").locator("> summary").click();
  await open.click();
  const composer = entry.getByTestId("invite-composer");
  await composer.getByTestId("composer-service").selectOption({ index: 1 });
  await composer.getByTestId("composer-send").click();
  const outcome = page.getByTestId("invite-outcome");
  await expect(outcome).toContainText(name, { timeout: T });
  await expect(outcome).toContainText(/Invitation created/i);
}

test("the waitlist sends a text for joining and one for the invitation, and none to a phone that sent STOP", async ({ browser, page, request }) => {
  test.setTimeout(180_000);
  const s = await textingStudio();
  await sql("update public.studios set send_waitlist_invitation_sms = true where id = $1", [s.studioId]);
  // The owner's own choice of a waitlist for new clients. The guard on the columns wants this permit, as the owner's command sets it.
  await sql(`do $do$
    begin
      perform set_config('hone.admission_mode_studio_id', '${s.studioId}'::uuid::text, true);
      update public.studios set new_client_admission_mode = 'waitlist', new_client_admission_mode_set_at = now() where id = '${s.studioId}'::uuid;
    end
    $do$;`);
  await sql(
    "select * from public.open_new_client_waitlist_admission_round($1, (select user_id from public.practitioners where studio_id = $1 and role = 'owner' and user_id is not null limit 1), 20)",
    [s.studioId],
  );
  const [person, stopped] = [newClient(PHONE.waitlist), newClient(PHONE.waitlistStopped)];
  // One phone gets one text about joining in 24 hours, so an earlier run of this test on the same stack must lie a day back. The time of a
  // claim is write-once, so this goes past the guard, on the two phones of this test only.
  await sql(
    `begin;
     set local session_replication_role = replica;
     update public.sms_outbound_messages m set claimed_at = m.claimed_at - interval '25 hours'
       from public.new_client_waitlist_entries e
      where e.id = m.waitlist_entry_id and m.purpose = 'waitlist_join_acknowledgement' and e.phone in ('${person.phone}', '${stopped.phone}');
     commit;`,
  );
  await joinWaitlist(browser, s, person);
  await expect.poll(() => statuses(s.studioId, "waitlist_join_acknowledgement"), { timeout: T }).toEqual(["accepted"]);
  await joinWaitlist(browser, s, stopped);
  await expect.poll(() => statuses(s.studioId, "waitlist_join_acknowledgement"), { timeout: T }).toEqual(["accepted", "accepted"]);
  expect((await say(request, stopped.phone, "STOP")).status()).toBe(200);

  await loginAsOwner(page, s);
  await invite(page, person.name);
  await expect.poll(() => statuses(s.studioId, "waitlist_invitation"), { timeout: T }).toEqual(["accepted"]);
  await invite(page, stopped.name);
  const invitations = () => sql("select status, skip_reason as why from public.sms_outbound_messages where studio_id = $1 and purpose = 'waitlist_invitation' order by created_at", [s.studioId]);
  await expect.poll(invitations, { timeout: T }).toEqual([
    { status: "accepted", why: null },
    { status: "skipped", why: "opted_out" },
  ]);
});
