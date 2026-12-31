import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { expect, test as base, type APIRequestContext, type Page } from "@playwright/test";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash-core";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV, isLoopbackUrl } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { getCancellationToken, seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { bookWithTexts, letStudioText, TEXTING_SETUP } from "./helpers/texting";
import { assertTwilioEgressFakeWired, markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

const view = { viewport: { width: 820, height: 1180 }, hasTouch: true };
const waits = { timeout: 30_000 };
const NOTIFICATIONS = "/portal?view=notifications";
const SAME = "+15875550150";
const STOP = "+17055550150";
type Count = (expected: number) => void;

const test = base.extend<{ checkTexts: Count }>({
  checkTexts: [async ({ baseURL }, use, info) => {
    const env = info.config.webServer?.env;
    assertTwilioEgressFakeWired(env);
    if (!env || baseURL !== E2E_APP_ORIGIN || env.NEXT_PUBLIC_APP_ORIGIN !== E2E_APP_ORIGIN ||
        ![E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_SUPABASE_URL].every(isLoopbackUrl) ||
        env.HONE_E2E_FAKE_RESEND !== "1" || !env.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_FAKE_RESEND_LEDGER !== E2E_WEB_SERVER_ENV.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_TWILIO_EGRESS_LOG !== E2E_WEB_SERVER_ENV.HONE_E2E_TWILIO_EGRESS_LOG ||
        env.TWILIO_WEBHOOK_BASE_URL !== E2E_APP_ORIGIN ||
        env.TWILIO_ACCOUNT_SID !== E2E_WEB_SERVER_ENV.TWILIO_ACCOUNT_SID ||
        env.TWILIO_AUTH_TOKEN !== E2E_WEB_SERVER_ENV.TWILIO_AUTH_TOKEN ||
        env.TWILIO_FROM_NUMBER !== E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER) {
      throw new Error("Appointment changes require the isolated local stack and both fake transports.");
    }
    const start = markTwilioEgress();
    let expected = 0;
    const check = (count: number) => {
      expected = count;
      const sends = readTwilioEgress(start).filter(row => row.kind !== "stop_read");
      expect(sends.length, "all mock sends across every destination").toBe(expected);
      expect(sends.every(row => row.kind === "message" && row.mode === "accept" &&
        row.toLast4 === "0150" && (row.bodyBytes ?? 0) > 0)).toBe(true);
    };
    await use(check);
    check(expected);
  }, { auto: true }],
});
test.use({ ...view, trace: "off", screenshot: "off", video: "off" });

async function messagingStudio() {
  const seed = await seedE2eStudio(undefined, { booking: "legacy" });
  await letStudioText(seed);
  return seed;
}

const saved = (seed: E2eSeed) => sql(
  "select cancellations,reschedules from public.appointment_change_sms_settings where studio_id=$1", [seed.studioId],
);

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

async function setup(page: Page, seed: E2eSeed) {
  await loginAsOwner(page, seed);
  await page.goto(TEXTING_SETUP);
  const card = page.getByTestId("appointment-change-settings");
  const cancel = card.getByRole("switch", { name: "Cancellations" });
  const move = card.getByRole("switch", { name: "Rescheduled appointments" });
  await expect(cancel).toBeVisible();
  await expect(cancel).not.toBeChecked();
  await expect(move).not.toBeChecked();
  expect(await saved(seed)).toEqual([]);
  await fits(page);
  return { card, cancel, move };
}

async function enable(page: Page, seed: E2eSeed) {
  const { cancel, move } = await setup(page, seed);
  await cancel.click();
  await expect.poll(() => saved(seed), waits).toEqual([{ cancellations: true, reschedules: false }]);
  await expect(cancel).toBeChecked();
  await expect(move).not.toBeChecked();
  await move.click();
  await expect.poll(() => saved(seed), waits).toEqual([{ cancellations: true, reschedules: true }]);
  await page.reload();
  await expect(move).toBeChecked();
  await expect(cancel).toBeChecked();
  return { cancel, move };
}

async function openLocalLink(page: Page, link: string) {
  if (!/^\/(portal\/verify|reschedule|cancel)\/[A-Za-z0-9._-]+$/.test(link)) throw new Error("Unexpected local link.");
  const path = "/__e2e/appointment-change-inbox";
  await page.route(path, route => route.fulfill({
    contentType: "text/html", body: `<a href="${link}">Open local email</a>`,
  }), { times: 1 });
  await page.goto(path);
  await page.getByRole("link", { name: "Open local email" }).click();
}

async function subject(page: Page, seed: E2eSeed, phone: string) {
  const email = "success+change-" + seed.runId + "@harness.local";
  await bookWithTexts(page, seed, { name: "Fictional client", email, phone });
  const [booked] = await sql<{ appointment: string; client: string }>(
    `select a.id as appointment, a.client_id as client from public.appointments a join public.clients c on c.id=a.client_id
     where a.studio_id=$1 and c.studio_id=$1 and lower(c.email)=lower($2) and a.status='confirmed'`, [seed.studioId, email]);
  if (!booked) throw new Error("Expected one synthetic booking.");
  await sql("update public.studios set cancellation_policy_text='Please give notice.' where id=$1", [seed.studioId]);
  const token = randomBytes(32).toString("base64url");
  await sql(`insert into public.client_portal_magic_links (studio_id,client_id,email_normalized,token_hash,expires_at)
    select studio_id,id,normalized_email,$3,now()+interval '1 hour' from public.clients where studio_id=$1 and id=$2`,
    [seed.studioId, booked.client, createHash("sha256").update(token).digest("hex")]);
  await openLocalLink(page, "/portal/verify/" + token);
  await page.getByRole("button", { name: /continue to portal/i }).click();
  await expect.poll(() => new URL(page.url()).pathname === "/portal").toBe(true);
  await page.goto(NOTIFICATIONS);
  return { ...booked, email, phone, seed };
}

type Subject = Awaited<ReturnType<typeof subject>>;
const choices = (s: Subject) => sql(`select accepted,wording_version as version,
  coalesce(position('cancelled or rescheduled' in wording_text)>0 and position('Reply STOP' in wording_text)>0,false) as disclosed
  from public.appointment_change_sms_choices where studio_id=$1 and client_id=$2 order by seq`, [s.seed.studioId, s.client]);
const AGREED = { accepted: true, version: "appointment_changes_v1", disclosed: true };
const WITHDRAWN = { accepted: false, version: null, disclosed: false };
const records = (s: Subject) => sql(`select purpose,status,provider_message_sid is not null as acknowledged
  from public.sms_outbound_messages where studio_id=$1 order by created_at,id`, [s.seed.studioId]);
const accepted = (purpose: string) => ({ purpose: "appointment_" + purpose, status: "accepted", acknowledged: true });

async function agree(page: Page, s: Subject, prior: unknown[] = []) {
  const panel = page.getByTestId("portal-appointment-changes");
  const check = panel.getByRole("checkbox", { name: /I agree to texts from/i });
  const save = panel.getByRole("button", { name: "Agree to appointment change texts" });
  await expect(check).toBeVisible();
  await expect(check).not.toBeChecked();
  await expect(save).toBeDisabled();
  await expect(panel.getByRole("link", { name: "Text messaging terms" })).toHaveAttribute("href", "/sms-terms");
  const markup = await panel.innerHTML();
  expect(markup.includes(s.phone) || markup.includes(s.email) || markup.includes(s.client)).toBe(false);
  expect(markup.includes(s.phone.slice(-4))).toBe(true);
  await fits(page);
  expect(await choices(s)).toEqual(prior);
  await check.check();
  await save.click();
  await expect.poll(() => choices(s), waits).toEqual([...prior, AGREED]);
  await page.reload();
  await expect(panel.getByRole("button", { name: "Turn off appointment change texts" })).toBeVisible();
  await expect(check).toHaveCount(0);
}

async function move(page: Page, s: Subject, appointment: string, days: number) {
  const token = await getCancellationToken(s.seed.studioId, appointment);
  if (!token) throw new Error("Missing synthetic reschedule link.");
  await openLocalLink(page, "/reschedule/" + token);
  await expect(page.getByRole("heading", { name: "Reschedule appointment" })).toBeVisible();
  const field = page.locator('input[type="date"]');
  const day = new Date((await field.inputValue()) + "T12:00:00Z");
  day.setUTCDate(day.getUTCDate() + days);
  await expect(async () => {
    const year = await page.evaluate(() => new Date().getFullYear());
    const label = day.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric",
      year: day.getUTCFullYear() === year ? undefined : "numeric" });
    await field.fill(day.toISOString().slice(0, 10));
    await expect(page.getByText("Available times for " + label, { exact: true })).toBeVisible({ timeout: 2_000 });
  }).toPass(waits);
  await expect(page.getByText(/Loading slots/)).toHaveCount(0);
  await page.getByRole("button", { name: /^\d{1,2}:\d{2} (AM|PM)$/ }).last().click();
  await page.getByRole("checkbox").check();
  const mark = markResendLedger();
  await page.getByRole("button", { name: /confirm new time/i }).click();
  await expect(page.getByText(/You.re rescheduled\./i)).toBeVisible(waits);
  expect(readResendLedger(mark, { to: s.email }).map(row => row.mode)).toEqual(["success"]);
  const successors = await sql<{ id: string }>(`select id from public.appointments
    where studio_id=$1 and client_id=$2 and rescheduled_from_appointment_id=$3 and status='confirmed'`,
    [s.seed.studioId, s.client, appointment]);
  expect(successors.length).toBe(1);
  return successors[0]!.id;
}

async function cancel(page: Page, s: Subject, appointment: string) {
  const token = await getCancellationToken(s.seed.studioId, appointment);
  if (!token) throw new Error("Missing synthetic cancellation link.");
  await openLocalLink(page, "/cancel/" + token);
  await page.getByRole("checkbox", { name: /policy|policies|acknowledge/i }).check();
  const mark = markResendLedger();
  await page.getByRole("button", { name: /cancel appointment/i }).click();
  await expect.poll(() => sql("select status from public.appointments where id=$1 and studio_id=$2",
    [appointment, s.seed.studioId]), waits).toEqual([{ status: "cancelled" }]);
  await expect.poll(() => readResendLedger(mark, { to: s.seed.ownerEmail }).length, waits).toBe(1);
  await expect(page.getByText(/cancelled/i).first()).toBeVisible(waits);
  expect(readResendLedger(mark, { to: s.email }).length).toBe(0);
}

async function keyword(request: APIRequestContext, body: "STOP" | "START") {
  const url = E2E_APP_ORIGIN + "/api/twilio/inbound-sms";
  const form: Record<string, string> = {
    AccountSid: E2E_WEB_SERVER_ENV.TWILIO_ACCOUNT_SID, From: STOP, To: E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER,
    Body: body, MessageSid: "SM" + randomUUID().replaceAll("-", ""),
  };
  const payload = Object.keys(form).sort().reduce((s, key) => s + key + form[key], url);
  const signature = createHmac("sha1", E2E_WEB_SERVER_ENV.TWILIO_AUTH_TOKEN).update(payload).digest("base64");
  const response = await request.post(url, { form, headers: { "x-twilio-signature": signature }, maxRedirects: 0 });
  expect(response.status()).toBe(200);
}

const priorConsent = (s: Subject) => sql(`select e.purpose::text, e.wording_version as version, b.event_id is not null as bound
  from public.sms_consent_events e left join public.sms_client_consent_bindings b on b.event_id=e.id and b.client_id=e.client_id
  where e.studio_id=$1 and e.client_id=$2 order by e.purpose::text`, [s.seed.studioId, s.client]);

test("appointment change switches belong to this studio’s active owner and can be turned off during a hold",
  { tag: "@exclusive" }, async ({ page, browser, baseURL, checkTexts }) => {
    test.setTimeout(150_000);
    const seed = await messagingStudio();
    const other = await messagingStudio();
    const member = await seedE2eMember(seed);
    const switches = await enable(page, seed);
    const staff = await browser.newContext({ baseURL, ...view });
    const unrelated = await browser.newContext({ baseURL, ...view });
    try {
      const colleague = await staff.newPage();
      await loginByMagicLink(colleague, member.email);
      await colleague.goto(TEXTING_SETUP);
      await expect(colleague.getByTestId("owner-only-denied")).toBeVisible();
      await expect(colleague.getByTestId("appointment-change-settings")).toHaveCount(0);
      await setup(await unrelated.newPage(), other);
      expect(await saved(seed)).toEqual([{ cancellations: true, reschedules: true }]);
      await sql("select public.set_studio_sms_pause($1,true,'e2e-operator','Synthetic pause')", [seed.studioId]);
      await page.reload();
      await switches.move.click();
      await expect.poll(() => saved(seed), waits).toEqual([{ cancellations: true, reschedules: false }]);
      await page.reload();
      await expect(switches.cancel).toBeChecked();
      await expect(switches.move).toBeDisabled();
      await switches.cancel.click();
      await expect.poll(() => saved(seed), waits).toEqual([{ cancellations: false, reschedules: false }]);
      expect(await saved(other)).toEqual([]);
      checkTexts(0);
    } finally {
      await staff.close();
      await unrelated.close();
    }
  });

test("one optional agreement replaces a public move confirmation only while selected and preserves the separate emails",
  { tag: "@exclusive" }, async ({ page, browser, baseURL, checkTexts }) => {
    test.setTimeout(210_000);
    const seed = await messagingStudio();
    await enable(page, seed);
    const personal = await browser.newContext({ baseURL, ...view });
    try {
      const client = await personal.newPage();
      const s = await subject(client, seed, SAME);
      const old = await priorConsent(s);
      expect(old).toEqual(["appointment_confirmations", "appointment_reminders"].map(purpose => ({
        purpose, version: "appointment_sms_consent_v2", bound: true,
      })));
      const expected = [accepted("confirmation")];
      await expect.poll(() => records(s), waits).toEqual(expected);
      await agree(client, s);
      const turnOff = client.getByTestId("portal-appointment-changes").getByRole("button", { name: "Turn off appointment change texts" });
      await turnOff.click();
      await expect.poll(() => choices(s), waits).toEqual([AGREED, WITHDRAWN]);
      checkTexts(1);
      const legacy = await move(client, s, s.appointment, 2);
      expected.push(accepted("confirmation"));
      await expect.poll(() => records(s), waits).toEqual(expected);
      checkTexts(2);
      await client.goto(NOTIFICATIONS);
      await agree(client, s, [AGREED, WITHDRAWN]);
      checkTexts(2);
      const latest = await move(client, s, legacy, 4);
      expected.push(accepted("reschedule"));
      await expect.poll(() => records(s), waits).toEqual(expected);
      checkTexts(3);
      await cancel(client, s, latest);
      expected.push(accepted("cancellation"));
      await expect.poll(() => records(s), waits).toEqual(expected);
      expect(await sql(`select count(*)::int as n from public.sms_outbound_messages
        where studio_id=$1 and appointment_id=$2 and purpose in ('appointment_reschedule','appointment_cancellation')`,
        [seed.studioId, latest])).toEqual([{ n: 2 }]);
      expect(await priorConsent(s)).toEqual(old);
      checkTexts(4);
    } finally {
      await personal.close();
    }
  });

test("a signed STOP after personal opt-in suppresses cancellation SMS and preserves the studio notification",
  { tag: "@exclusive" }, async ({ page, browser, baseURL, request, checkTexts }) => {
    test.setTimeout(210_000);
    const seed = await messagingStudio();
    await enable(page, seed);
    const personal = await browser.newContext({ baseURL, ...view });
    let sentStop = false;
    try {
      const client = await personal.newPage();
      const s = await subject(client, seed, STOP);
      const initial = [accepted("confirmation")];
      await expect.poll(() => records(s), waits).toEqual(initial);
      await agree(client, s);
      checkTexts(1);
      const latest = await move(client, s, s.appointment, 2);
      initial.push(accepted("reschedule"));
      await expect.poll(() => records(s), waits).toEqual(initial);
      checkTexts(2);
      sentStop = true;
      await keyword(request, "STOP");
      const keys = ledgerPhoneArgs(STOP, E2E_WEB_SERVER_ENV);
      if (!keys.ok) throw new Error("Missing synthetic keyring.");
      const standing = () => sql(`select exists(select 1 from jsonb_array_elements(
        public.sms_send_permission_facts($1,$2,null,$3::jsonb,$4::text[])->'keywords') k
        where k->>'stop_stands'='true') as standing`,
        [seed.studioId, STOP, JSON.stringify(keys.args.p_phone_hashes), keys.args.p_key_ids]);
      expect(await standing()).toEqual([{ standing: true }]);
      await cancel(client, s, latest);
      await expect.poll(() => sql(`select count(*)::int as pending from public.appointment_change_sms_events
        where studio_id=$1 and appointment_id=$2 and purpose='appointment_cancellation' and state<>'closed'`,
        [seed.studioId, latest]), waits).toEqual([{ pending: 0 }]);
      expect(await records(s)).toEqual(initial);
      expect(await choices(s)).toEqual([AGREED]);
      expect(await standing()).toEqual([{ standing: true }]);
      checkTexts(2);
    } finally {
      await personal.close();
      if (sentStop) await keyword(request, "START");
    }
  });
