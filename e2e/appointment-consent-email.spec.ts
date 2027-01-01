import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash-core";
import { waitForSignInMail } from "./helpers/email-code";
import { E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_WEB_SERVER_ENV, isLoopbackUrl } from "./helpers/local-env";
import { listMessageIds } from "./helpers/mail";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { bookWithTexts, letStudioText, OLDER_WORDS } from "./helpers/texting";
import { assertTwilioEgressFakeWired, markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

// Privacy: the local inbox contains a single-use link. Never put it in a trace, screenshot, video or assertion.
test.use({ trace: "off", screenshot: "off", video: "off", viewport: { width: 810, height: 1080 } });
test.setTimeout(180_000);
const T = 30_000;
const VERSION = "appointment_sms_consent_v2";
const PURPOSES = ["appointment_confirmations", "appointment_reminders"];
const phoneViewport = { width: 390, height: 844 };

test.beforeEach(async ({ baseURL }, info) => {
  const env = info.config.webServer?.env;
  assertTwilioEgressFakeWired(env);
  if (!env || baseURL !== E2E_APP_ORIGIN || env.NEXT_PUBLIC_APP_ORIGIN !== E2E_APP_ORIGIN ||
      ![E2E_APP_ORIGIN, E2E_MAILPIT_URL, E2E_DB_URL].every(isLoopbackUrl) ||
      env.HONE_E2E_FAKE_RESEND !== "1" || !env.HONE_E2E_FAKE_RESEND_LEDGER ||
      env.HONE_E2E_FAKE_RESEND_LEDGER !== E2E_WEB_SERVER_ENV.HONE_E2E_FAKE_RESEND_LEDGER ||
      env.HONE_E2E_TWILIO_EGRESS_LOG !== E2E_WEB_SERVER_ENV.HONE_E2E_TWILIO_EGRESS_LOG) {
    throw new Error("Personal consent requires the guarded local browser server and its fake transports.");
  }
});

type Client = { id: string; email: string; phone: string };
async function priorAgreement(seed: E2eSeed, phone: string): Promise<Client> {
  const id = randomUUID();
  const email = `success+renew-${seed.runId}-${id.slice(0, 8)}@harness.local`;
  await sql(
    `insert into public.clients (id, studio_id, name, email, phone, sms_consent_at, sms_consent_source)
     values ($1, $2, 'Fictional client', $3, $4, now() - interval '30 days', 'public_booking')`,
    [id, seed.studioId, email, phone],
  );
  return { id, email, phone };
}

async function signInPractitioner(page: Page, seed: E2eSeed) {
  const { email } = await seedE2eMember(seed);
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: "Send magic link" }).click();
  await expect(page.getByText("Check your email.", { exact: true })).toBeVisible({ timeout: T });
  const mail = await waitForSignInMail(email, seen);
  const input = page.getByLabel("Sign-in code");
  await expect(input).toBeEditable();
  await input.fill(mail.code).catch(() => { throw new Error("Cannot enter the local sign-in code."); });
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/dashboard/, { timeout: T });
}

async function requestCard(page: Page, client: Client) {
  await page.goto(`/clients/${client.id}?tab=messages`);
  const messages = page.getByTestId("profile-messages-tab");
  await expect(messages).toBeVisible({ timeout: T });
  return messages.getByTestId("text-consent-request");
}

async function requestLink(page: Page, seed: E2eSeed, client: Client) {
  const mark = markResendLedger();
  const received = () => readResendLedger(mark, { to: client.email });
  const card = await requestCard(page, client);
  const request = card.getByRole("button", { name: "Request text consent", exact: true });
  await expect(request).toBeVisible();
  expect(received().length, "visiting the chart sends no email").toBe(0);
  await request.click();
  await expect(card).toContainText("Request sent. Nothing changes until the client agrees on their own page.", { timeout: T });
  await expect(request).toHaveCount(0);

  const mail = received();
  expect(mail.length, "one personal email").toBe(1);
  const [message] = mail;
  expect(message.mode === "success" && message.subject === `${seed.studioName} asks: may they text you about your appointments?`).toBe(true);
  expect(Boolean(message.text?.includes("Nothing changes unless you agree.") && message.text.includes("The link expires in 14 days."))).toBe(true);
  const links = message.hrefs?.filter((url) => url.includes("/text-consent/")) ?? [];
  if (links.length !== 1 || !message.html?.includes(`href="${links[0]}"`) || !message.text?.includes(links[0])) {
    throw new Error("Expected one matching link in both parts of the fictional inbox message.");
  }
  const link = links[0];
  const path = link.slice(E2E_APP_ORIGIN.length);
  if (!link.startsWith(E2E_APP_ORIGIN + "/") || !/^\/text-consent\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(path)) {
    throw new Error("Refusing to open a link outside the guarded consent route.");
  }
  return path;
}

async function followEmail(page: Page, path: string) {
  // Security: only the local inbox is simulated. The signed target and the application's GET and POST remain intact.
  const inbox = "/__e2e/open-appointment-consent";
  await page.route(inbox, (route) => route.fulfill({
    contentType: "text/html",
    body: `<a href="${path}">Read the agreement</a>`,
  }), { times: 1 });
  await page.goto(inbox);
  await page.getByRole("link", { name: "Read the agreement" }).click();
  await expect.poll(() => page.url() === E2E_APP_ORIGIN + path, { timeout: T }).toBe(true);
}

const checkbox = (page: Page) => page.getByRole("checkbox", { name: OLDER_WORDS });
const refusal = (page: Page) => page.getByRole("main").getByRole("alert");
const save = (page: Page) => page.getByRole("button", { name: "Save my choice", exact: true });
const words = (seed: E2eSeed) => [
  `Text me appointment confirmations and reminders from Hone on behalf of ${seed.studioName}.`,
  "Appointment confirmations and reminders only. Messages: usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again.",
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out.",
  "Consent isn't a condition of booking. Email will still be used for appointment messages.",
];

async function openForm(page: Page, path: string, seed: E2eSeed, client: Client) {
  await followEmail(page, path);
  await expect(page.getByTestId("studio-link-header")).toContainText(`Text messages from ${seed.studioName}`);
  await expect(save(page)).toBeEnabled({ timeout: T });
  await expect(checkbox(page)).not.toBeChecked();
  const main = page.getByRole("main");
  for (const line of words(seed)) await expect(main.getByText(line, { exact: true })).toBeVisible();
  await expect(main.getByRole("link", { name: "SMS terms", exact: true })).toHaveAttribute("href", "/sms-terms");
  const visible = await main.innerText();
  expect(visible.includes("ending in " + client.phone.slice(-4))).toBe(true);
  expect(visible.includes(client.email) || visible.replace(/\D/g, "").includes(client.phone.slice(-10))).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
}

async function noLongerUsable(page: Page, path: string) {
  await followEmail(page, path);
  await expect(page.getByRole("heading", { name: /This link can.t be used/ })).toBeVisible();
  await expect(page.getByTestId("studio-link-header")).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(save(page)).toHaveCount(0);
}

async function savedChoice(page: Page, seed: E2eSeed) {
  const done = page.getByTestId("text-consent-done");
  await expect(done).toContainText(`Thank you. ${seed.studioName} has your agreement.`);
  await expect(done).toContainText("You may receive confirmations or reminders by text only if your studio has turned them on and can send texts to your number.");
  await expect(done).toContainText("Saving your choice does not undo a STOP.");
  await expect(done).not.toContainText("Texts start");
  await expect(save(page)).toHaveCount(0);
}

async function proof(seed: E2eSeed, client: Client, agreed = false) {
  const args = [seed.studioId, client.id, client.phone];
  const evidence = await sql(
    `select e.purpose::text, e.source, e.wording_version,
            e.wording_text = $4 and e.phone_e164 = $3 as exact,
            e.phone_verified_at is null and e.verification_method is null as unverified,
            b.client_id = e.client_id as bound
       from public.sms_consent_events e left join public.sms_client_consent_bindings b on b.event_id = e.id
      where e.studio_id = $1 and e.client_id = $2 order by e.purpose`,
    [...args, words(seed).join("\n")],
  );
  expect(evidence).toEqual(agreed ? PURPOSES.map((purpose) => ({
    purpose, source: "practitioner_requested", wording_version: VERSION, exact: true, unverified: true, bound: true,
  })) : []);
  expect(await sql(
    `select public.sms_client_consent_version($1, $3, 'appointment_confirmations', $2) as confirmations,
            public.sms_client_consent_version($1, $3, 'appointment_reminders', $2) as reminders,
            (select count(*)::int from public.sms_client_consent_bindings where client_id = $2) as bindings`,
    args,
  )).toEqual([{ confirmations: agreed ? VERSION : "", reminders: agreed ? VERSION : "", bindings: agreed ? 2 : 0 }]);
}

async function noTexts(seed: E2eSeed, since: ReturnType<typeof markTwilioEgress>) {
  expect(readTwilioEgress(since).length, "no Twilio attempt, including verification or a provider lookup").toBe(0);
  expect(await sql("select count(*)::int as n from public.sms_outbound_messages where studio_id = $1", [seed.studioId])).toEqual([{ n: 0 }]);
}

async function clientWindow(browser: Browser, visit: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ baseURL: E2E_APP_ORIGIN, viewport: phoneViewport, hasTouch: true });
  try {
    await visit(await context.newPage());
  } finally {
    await context.close();
  }
}

// The fake Twilio log covers the whole stack, including attempts to unexpected destinations.
test("the client alone renews both appointment purposes once, with no agreement for another client on that phone", { tag: "@exclusive" }, async ({ page, browser }) => {
  const since = markTwilioEgress();
  const seed = await seedE2eStudio();
  await letStudioText(seed);
  const client = await priorAgreement(seed, "+12575550186");
  const other = await priorAgreement(seed, client.phone);
  await signInPractitioner(page, seed);
  const mail = markResendLedger();
  const path = await requestLink(page, seed, client);
  await proof(seed, client);
  await clientWindow(browser, async (phone) => {
    await openForm(phone, path, seed, client);
    await save(phone).click();
    await expect(refusal(phone)).toHaveText("Tick the box to agree, or close this page to leave things as they are.");
    await proof(seed, client);

    const otherTab = await phone.context().newPage();
    await openForm(otherTab, path, seed, client);
    await checkbox(otherTab).check();
    await checkbox(phone).check();
    await save(phone).click();
    await savedChoice(phone, seed);
    await proof(seed, client, true);
    await save(otherTab).click();
    await expect(refusal(otherTab)).toContainText("This link can't be used any more.");
    await noLongerUsable(phone, path);
  });
  await proof(seed, client, true);
  await proof(seed, other);
  await expect(await requestCard(page, client)).toHaveCount(0);
  await expect(await requestCard(page, other)).toBeVisible();
  expect(readResendLedger(mail, { to: client.email }).length).toBe(1);
  expect(readResendLedger(mail, { to: other.email }).length).toBe(0);
  await noTexts(seed, since);
});

test("email changes and STOP retire old links, then a same-number START permits a fresh choice", { tag: "@exclusive" }, async ({ page, browser }) => {
  const since = markTwilioEgress();
  const seed = await seedE2eStudio();
  await letStudioText(seed);
  await signInPractitioner(page, seed);
  // Constraint: a STOP stays with its phone across retries on a preserved stack. Reserve an unused fictional number.
  const [available] = await sql<{ phone: string }>(
    `select phone from (select '+186755501' || n::text as phone from generate_series(10, 49) n) f
      where not exists (select 1 from public.clients c where c.sms_phone = f.phone)
      order by phone limit 1`,
  );
  if (!available) throw new Error("No unused local STOP fixture number.");
  const client = await priorAgreement(seed, available.phone);
  const first = await requestLink(page, seed, client);
  await clientWindow(browser, async (phone) => {
    await openForm(phone, first, seed, client);
    await checkbox(phone).check();
    for (const address of [`other-${seed.runId}@harness.local`, client.email]) {
      expect(await sql("update public.clients set email = $3 where studio_id = $1 and id = $2 returning true as changed", [seed.studioId, client.id, address]))
        .toEqual([{ changed: true }]);
    }
    await save(phone).click();
    await expect(refusal(phone)).toContainText("This link can't be used any more.");
    await noLongerUsable(phone, first);
    await proof(seed, client);

    const replacement = await requestLink(page, seed, client);
    expect(replacement !== first).toBe(true);
    await openForm(phone, replacement, seed, client);
    await checkbox(phone).check();
    const hashed = ledgerPhoneArgs(client.phone, E2E_WEB_SERVER_ENV);
    if (!hashed.ok) throw new Error("Missing synthetic phone hash keyring.");
    const { p_phone_hashes, p_active_key_id, p_key_ids } = hashed.args;
    const sender = E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER;
    const stopId = "SM" + randomUUID().replaceAll("-", "");
    expect(await sql(
      "select public.record_sms_keyword($1, $2, 'stop', $3, $4::jsonb, $5, $6::text[]) as result",
      [sender, client.phone, stopId, JSON.stringify(p_phone_hashes), p_active_key_id, p_key_ids],
    )).toEqual([{ result: "recorded" }]);
    await save(phone).click();
    await expect(refusal(phone)).toContainText("This link can't be used any more.");
    await noLongerUsable(phone, replacement);
    await proof(seed, client);
    expect(await sql(
      `select exists (
         select 1 from jsonb_array_elements(public.sms_send_permission_facts($1, $2, null, $3::jsonb, $4::text[])->'keywords') as item
         where item->>'sender' = $5 and item->>'stop_stands' = 'true'
       ) as stopped`,
      [seed.studioId, client.phone, JSON.stringify(p_phone_hashes), p_key_ids, E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER],
    )).toEqual([{ stopped: true }]);
    await expect(await requestCard(page, client)).toHaveCount(0);

    // Mirror the inbound route's millisecond stamp from the actual ledger event. START never clears this row.
    expect(await sql(
      `update public.clients c set sms_opted_out_at = date_trunc('milliseconds', e.occurred_at), sms_opt_out_source = 'twilio_stop'
         from public.sms_keyword_events e
        where c.studio_id = $1 and c.id = $2 and c.sms_phone = $3 and c.sms_opted_out_at is null
          and e.message_sid = $4 and e.kind = 'stop' and e.sender_e164 = $5
        returning true as stamped`,
      [seed.studioId, client.id, client.phone, stopId, sender],
    )).toEqual([{ stamped: true }]);
    await expect(await requestCard(page, client)).toHaveCount(0);
    const mail = markResendLedger();
    expect(await sql(
      "select public.record_sms_keyword($1, $2, 'start', $3, $4::jsonb, $5, $6::text[]) as result",
      [sender, client.phone, "SM" + randomUUID().replaceAll("-", ""), JSON.stringify(p_phone_hashes), p_active_key_id, p_key_ids],
    )).toEqual([{ result: "restored" }]);
    await noLongerUsable(phone, replacement);
    await proof(seed, client);
    expect(readResendLedger(mail, { to: client.email }).length).toBe(0);
    const fresh = await requestLink(page, seed, client);
    expect(fresh !== replacement && fresh !== first).toBe(true);
    await openForm(phone, fresh, seed, client);
    await proof(seed, client);
    await checkbox(phone).check();
    await save(phone).click();
    await savedChoice(phone, seed);
    await proof(seed, client, true);
    await noLongerUsable(phone, fresh);
    expect(await sql(
      `select c.sms_opt_out_source = 'twilio_stop' and c.sms_opted_out_at = date_trunc('milliseconds', e.occurred_at) as preserved
         from public.clients c join public.sms_keyword_events e on e.message_sid = $3
        where c.studio_id = $1 and c.id = $2`,
      [seed.studioId, client.id, stopId],
    )).toEqual([{ preserved: true }]);
    expect(readResendLedger(mail, { to: client.email }).length).toBe(1);
  });
  await noTexts(seed, since);
});

test("a Canadian shared sender keeps US destinations on email and offers no personal SMS request", { tag: "@exclusive" }, async ({ page, browser }) => {
  const since = markTwilioEgress();
  const seed = await seedE2eStudio(undefined, { booking: "legacy" });
  await letStudioText(seed);
  const prior = await priorAgreement(seed, "+12125550187");
  await signInPractitioner(page, seed);
  const mail = markResendLedger();
  await expect(await requestCard(page, prior)).toHaveCount(0);
  await proof(seed, prior);
  expect(readResendLedger(mail, { to: prior.email }).length).toBe(0);
  await noTexts(seed, since);

  const visitor = { name: "Fictional visitor", email: `success+visit-${seed.runId}@harness.local`, phone: "+12125550150" };
  await clientWindow(browser, (phone) => bookWithTexts(phone, seed, visitor));
  await expect.poll(() => readResendLedger(mail, { to: visitor.email }).filter((m) =>
    m.mode === "success" && m.subject.startsWith(`Your appointment with ${seed.studioName} is confirmed`),
  ).length, { timeout: T }).toBe(1);
  expect(await sql(
    `select count(*)::int as n from public.appointments a join public.clients c on c.id = a.client_id
      where a.studio_id = $1 and c.studio_id = $1 and lower(c.email) = lower($2) and a.status = 'confirmed'`,
    [seed.studioId, visitor.email],
  )).toEqual([{ n: 1 }]);
  expect(readTwilioEgress(since).filter((entry) => entry.kind !== "stop_read").length).toBe(0);
  expect(await sql("select count(*)::int as n from public.sms_outbound_messages where studio_id = $1 and status <> 'skipped'", [seed.studioId]))
    .toEqual([{ n: 0 }]);
});
