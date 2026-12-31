import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { expect, test as base, type APIRequestContext, type Page } from "@playwright/test";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash-core";
import { asReceptionist as asAuthenticatedUser } from "./helpers/desk";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_WEB_SERVER_ENV, isLoopbackUrl } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { seedE2eMember, seedE2eStudio, seedSecondStudioForSameUser, sql, type E2eSeed } from "./helpers/seed";
import { letStudioText, OLDER_WORDS, TEXTING_SETUP } from "./helpers/texting";
import { assertTwilioEgressFakeWired, markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

type WatchStudio = (studio: { studioId: string; clientEmail?: string }) => void;

const test = base.extend<{ watchStudio: WatchStudio }>({
  watchStudio: [async ({ baseURL }, use, info) => {
    const env = info.config.webServer?.env;
    assertTwilioEgressFakeWired(env);
    if (!env || baseURL !== E2E_APP_ORIGIN || env.NEXT_PUBLIC_APP_ORIGIN !== E2E_APP_ORIGIN ||
        ![E2E_APP_ORIGIN, E2E_MAILPIT_URL, E2E_DB_URL].every(isLoopbackUrl) ||
        env.HONE_E2E_FAKE_RESEND !== "1" || !env.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_FAKE_RESEND_LEDGER !== E2E_WEB_SERVER_ENV.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_TWILIO_EGRESS_LOG !== E2E_WEB_SERVER_ENV.HONE_E2E_TWILIO_EGRESS_LOG) {
      throw new Error("Personal consent requires the guarded local browser server and its fake transports.");
    }

    // The automatic fixture starts before page creation and seeding. The exclusive pass owns the whole send log.
    const sms = markTwilioEgress();
    const mail = markResendLedger();
    const studios = new Set<string>();
    const recipients = new Set<string>();
    await use(({ studioId, clientEmail }) => {
      studios.add(studioId);
      if (clientEmail) recipients.add(clientEmail);
    });

    expect(readTwilioEgress(sms).filter(row => row.kind !== "stop_read").length, "no Twilio send attempts to any number").toBe(0);
    for (const to of recipients) expect(readResendLedger(mail, { to }).length).toBe(0);
    for (const id of studios) {
      expect(await sql("select count(*)::int as n from public.sms_outbound_messages where studio_id = $1", [id])).toEqual([{ n: 0 }]);
    }
  }, { auto: true }],
});

// Keep single-use links, cookies and contact details out of browser artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });

const NOTIFICATIONS = "/portal?view=notifications";
const STAMP = "2026-01-03T10:00:00Z";
// Distinct fictional numbers because a STOP is shared across the local stack.
const PHONE = { renew: "+19025550181", race: "+15065550182", replacement: "+17095550183", other: "+19055550184" };

async function fixture(phone: string) {
  const seed = await seedE2eStudio(undefined, { booking: "legacy" });
  await letStudioText(seed);
  const id = randomUUID();
  await sql(
    `insert into public.clients (id, studio_id, name, phone, email, sms_consent_at, sms_consent_source)
     values ($1, $2, 'Renewal example', $3, $4, $5, 'public_booking')`,
    [id, seed.studioId, phone, seed.clientEmail, STAMP],
  );
  await sql(
    `insert into public.client_reminder_preferences (studio_id, client_id, reminder, enabled)
     values ($1, $2, 'sms_24h', false)`,
    [seed.studioId, id],
  );
  return { seed, id, phone };
}

type Subject = Awaited<ReturnType<typeof fixture>>;

// Use the ordinary verification page, as in portal-session-identity. The reporter sees only the local inbox path.
async function enterPortal(page: Page, { seed, id }: Subject) {
  const token = randomBytes(32).toString("base64url");
  await sql(
    `insert into public.client_portal_magic_links (studio_id, client_id, email_normalized, token_hash, expires_at)
     select studio_id, id, normalized_email, $3, now() + interval '1 hour' from public.clients where studio_id = $1 and id = $2`,
    [seed.studioId, id, createHash("sha256").update(token).digest("hex")],
  );
  const inbox = "/__e2e/open-client-email";
  await page.route(inbox, route => route.fulfill({
    contentType: "text/html",
    body: `<a href="/portal/verify/${token}">Open email link</a>`,
  }), { times: 1 });
  await page.goto(inbox);
  await page.getByRole("link", { name: "Open email link" }).click();
  await page.getByRole("button", { name: /continue to portal/i }).click();
  await expect.poll(() => new URL(page.url()).pathname === "/portal").toBe(true);
  await page.goto(NOTIFICATIONS);
}

async function prepareRenewal(page: Page, { seed, phone }: Subject) {
  const offer = page.getByTestId("portal-sms-renewal");
  const check = offer.getByRole("checkbox", { name: OLDER_WORDS });
  const button = offer.getByRole("button", { name: "Renew appointment texts" });
  await expect(check).toBeVisible();
  await expect(check).not.toBeChecked();
  await expect(button).toBeDisabled();
  const copy = await offer.innerText();
  expect(copy.includes(`ending in ${phone.slice(-4)}`)).toBe(true);
  const markup = await offer.innerHTML();
  expect(copy.replace(/\D/g, "").includes(phone.slice(-10)) || markup.includes(phone) || markup.includes(seed.clientEmail)).toBe(false);
  expect(copy.includes("STOP to opt out")).toBe(true);
  await check.check();
  await expect(button).toBeEnabled();
  return { offer, button };
}

async function agreements(page: Page) {
  await page.goto(TEXTING_SETUP);
  const panel = page.getByTestId("owner-sms-renewals");
  await panel.locator("summary").click();
  await expect(panel.getByRole("status").filter({ hasText: /^Page / })).toHaveText("Page 1");
  return panel;
}

async function evidence({ seed, id, phone }: Subject) {
  return sql(
    `select e.purpose, e.source, e.wording_version, e.phone_verified_at is null as unverified,
            e.phone_e164 = $3 and e.studio_id = $1 and e.client_id = $2 as scoped,
            position('STOP to opt out' in e.wording_text) > 0 as stop_disclosed, b.client_id is not null as bound
       from public.sms_consent_events e left join public.sms_client_consent_bindings b
         on b.event_id = e.id and b.client_id = e.client_id
      where e.studio_id = $1 or e.client_id = $2 order by e.purpose::text`,
    [seed.studioId, id, phone],
  );
}

test("only the client's explicit agreement renews both purposes and updates the owner’s report", { tag: "@exclusive" }, async ({ page, browser, baseURL, watchStudio }) => {
  test.setTimeout(120_000);
  const subject = await fixture(PHONE.renew);
  const { seed, id } = subject;
  watchStudio(seed);
  await loginAsOwner(page, seed);
  const pending = await agreements(page);
  const displayed = await pending.innerText();
  expect(displayed.includes(seed.clientEmail) || displayed.replace(/\D/g, "").includes(subject.phone.slice(-10))).toBe(false);
  const target = pending.locator('[data-renewal-status="needed"]');
  await expect(target).toContainText("Renewal needed");
  const link = target.getByRole("link", { name: "Renewal example" });
  expect((await link.getAttribute("href")) === `/clients/${id}?tab=messages#text-consent`).toBe(true);
  await link.click();
  await expect(page.getByTestId("text-consent-request").getByRole("button", { name: "Request text consent" })).toBeVisible();
  await expect(page.getByTestId("text-consent-request")).toContainText("Text consent doesn’t change email settings.");

  const context = await browser.newContext({ baseURL });
  try {
    const client = await context.newPage();
    await enterPortal(client, subject);
    const first = await prepareRenewal(client, subject);
    const another = await context.newPage();
    await another.goto(NOTIFICATIONS);
    const second = await prepareRenewal(another, subject);
    expect(await evidence(subject)).toEqual([]);
    await first.button.click();
    await expect(first.offer.getByRole("status")).toContainText("Agreement renewed. Your reminder settings stay the same.");
    await second.button.click();
    await expect(second.offer.getByRole("alert")).toContainText("This agreement is no longer available.");
    await client.reload();
    await expect(client.getByRole("heading", { name: "Text reminders" })).toBeVisible();
    await expect(first.offer).toHaveCount(0);

    const completed = await agreements(page);
    const renewed = completed.locator('[data-renewal-status="renewed"]');
    await expect(renewed.getByRole("link", { name: "Renewal example" })).toBeVisible();
    await expect(renewed).toContainText("Renewed");
    await expect(completed.locator('[data-renewal-status="needed"]')).toHaveCount(0);
    expect(await evidence(subject)).toEqual(["appointment_confirmations", "appointment_reminders"].map(purpose => ({
      purpose, source: "client_portal", wording_version: "appointment_sms_consent_v2", unverified: true, scoped: true, stop_disclosed: true, bound: true,
    })));
    expect(await sql(
      `select c.sms_consent_at = $3 and c.sms_consent_source = 'public_booking' as original, p.reminder, p.enabled
         from public.clients c left join public.client_reminder_preferences p on p.studio_id = c.studio_id and p.client_id = c.id
        where c.studio_id = $1 and c.id = $2`,
      [seed.studioId, id, STAMP],
    )).toEqual([{ original: true, reminder: "sms_24h", enabled: false }]);

    const outside = randomUUID();
    const email = `success+outside-${outside.slice(0, 8)}@harness.local`;
    watchStudio({ studioId: seed.studioId, clientEmail: email });
    await sql(
      `insert into public.clients (id, studio_id, name, phone, email, sms_consent_at, sms_consent_source)
       values ($1, $2, 'Outside example', $3, $4, $5, 'public_booking')`,
      [outside, seed.studioId, "+12025550180", email, STAMP],
    );
    const updated = await agreements(page);
    const unavailable = updated.locator('[data-renewal-status="needed"]').getByRole("link", { name: "Outside example" });
    expect((await unavailable.getAttribute("href")) === `/clients/${outside}?tab=messages#text-consent`).toBe(true);
    await unavailable.click();
    const guidance = page.getByTestId("text-consent-unavailable");
    await expect(guidance).toBeVisible();
    await expect(guidance).toBeInViewport();
    expect((await guidance.innerText()).trim() === "A request for appointment text consent isn’t available here. Check email settings separately.").toBe(true);
    await expect(guidance.locator("form,button,input,a")).toHaveCount(0);
    await expect(page.getByTestId("text-consent-request")).toHaveCount(0);
    await page.goto(`/clients/${outside}?tab=messages`);
    await expect(page.getByTestId("profile-messages-tab")).toBeVisible();
    await expect(guidance).toHaveCount(0);
    await expect(page.getByTestId("text-consent-request")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

// Same signed local callback as canadian-texting-journey, with the harness's dummy account.
async function keyword(request: APIRequestContext, body: "STOP" | "START") {
  const url = `${E2E_APP_ORIGIN}/api/twilio/inbound-sms`;
  const form: Record<string, string> = {
    AccountSid: E2E_WEB_SERVER_ENV.TWILIO_ACCOUNT_SID, From: PHONE.race, To: E2E_WEB_SERVER_ENV.TWILIO_FROM_NUMBER,
    Body: body, MessageSid: `SM${randomUUID().replace(/-/g, "")}`,
  };
  const payload = Object.keys(form).sort().reduce((s, key) => s + key + form[key], url);
  const signature = createHmac("sha1", E2E_WEB_SERVER_ENV.TWILIO_AUTH_TOKEN).update(payload).digest("base64");
  const response = await request.post(url, { form, headers: { "x-twilio-signature": signature } });
  expect(response.status()).toBe(200);
}

async function stopStands({ seed, phone }: Subject) {
  const keyring = ledgerPhoneArgs(phone, E2E_WEB_SERVER_ENV);
  if (!keyring.ok) throw new Error("Missing synthetic phone hashes.");
  const [row] = await sql<{ stopped: boolean }>(
    `select exists (select 1 from jsonb_array_elements(
       public.sms_send_permission_facts($1, $2, null, $3::jsonb, $4::text[]) -> 'keywords'
     ) k where k ->> 'stop_stands' = 'true') as stopped`,
    [seed.studioId, phone, JSON.stringify(keyring.args.p_phone_hashes), keyring.args.p_key_ids],
  );
  return row.stopped;
}

test("a contact round trip retires the old offer and a STOP before submission defeats the fresh one", { tag: "@exclusive" }, async ({ page, request, watchStudio }) => {
  test.setTimeout(90_000);
  const subject = await fixture(PHONE.race);
  watchStudio(subject.seed);
  await enterPortal(page, subject);
  const old = await prepareRenewal(page, subject);
  for (const phone of [PHONE.replacement, subject.phone]) {
    const changed = await sql("update public.clients set phone = $3 where studio_id = $1 and id = $2 returning true", [
      subject.seed.studioId, subject.id, phone,
    ]);
    expect(changed.length).toBe(1);
  }
  await old.button.click();
  await expect(old.offer.getByRole("alert")).toContainText("This agreement is no longer available.");
  expect(await evidence(subject)).toEqual([]);
  await page.reload();
  const fresh = await prepareRenewal(page, subject);
  expect(await stopStands(subject)).toBe(false);
  try {
    await keyword(request, "STOP");
    expect(await stopStands(subject)).toBe(true);
    await fresh.button.click();
    await expect(fresh.offer.getByRole("alert")).toContainText("This agreement is no longer available.");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Text reminders" })).toBeVisible();
    await expect(fresh.offer).toHaveCount(0);
    expect(await evidence(subject)).toEqual([]);
    expect(await stopStands(subject)).toBe(true);
  } finally {
    await keyword(request, "START");
  }
});

async function selectStudio(page: Page, studio: Pick<E2eSeed, "studioName">) {
  await page.goto("/no-access?reason=multiple-studios");
  await page.getByRole("button", { name: new RegExp(studio.studioName, "i") }).click();
  await page.waitForURL(/dashboard/);
}

test("the selected owner sees stable pages across an archive and a practitioner cannot read the report", { tag: "@exclusive" }, async ({ page, browser, baseURL, watchStudio }) => {
  test.setTimeout(120_000);
  const seed = await seedE2eStudio();
  watchStudio(seed);
  await loginAsOwner(page, seed);
  const other = await seedSecondStudioForSameUser(seed);
  watchStudio(other);
  const prefix = randomUUID().slice(0, 24);
  await sql(
    `insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source)
     select ($2 || lpad(i::text, 12, '0'))::uuid, $1, 'Example ' || i, $3, $4, 'public_booking'
     from generate_series(1, 51) i`,
    [seed.studioId, prefix, PHONE.other, STAMP],
  );
  await sql(
    `insert into public.clients (studio_id, name, phone, sms_consent_at, sms_consent_source)
     values ($1, 'Another studio', $2, $3, 'public_booking')`,
    [other.studioId, PHONE.other, STAMP],
  );
  await selectStudio(page, seed);
  const panel = await agreements(page);
  const links = panel.getByRole("link");
  const names = Array.from({ length: 51 }, (_, i) => `Example ${i + 1}`);
  await expect(links).toHaveText(names.slice(0, 50));
  await expect(panel.locator('[data-renewal-status="needed"]').first()).toContainText("No email on file");
  // Offset pagination would now skip the remaining client.
  await sql("update public.clients set archived_at = now() where studio_id = $1 and id = $2", [seed.studioId, prefix + "000000000001"]);
  await panel.getByRole("button", { name: "Next page" }).click();
  await expect(panel.getByRole("status").filter({ hasText: /^Page / })).toHaveText("Page 2");
  await expect(links).toHaveText(["Example 51"]);
  await expect(panel.getByRole("button", { name: "Next page" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Previous page" }).click();
  await expect(links).toHaveText(names.slice(1));
  await expect(panel.getByRole("button", { name: "Next page" })).toHaveCount(0);
  await selectStudio(page, other);
  const switched = await agreements(page);
  await expect(switched.getByRole("link")).toHaveText(["Another studio"]);

  const member = await seedE2eMember(seed);
  const context = await browser.newContext({ baseURL });
  try {
    const practitioner = await context.newPage();
    await loginByMagicLink(practitioner, member.email);
    await practitioner.goto(TEXTING_SETUP);
    await expect(practitioner.getByTestId("owner-only-denied")).toBeVisible();
    await expect(practitioner.getByTestId("owner-sms-renewals")).toHaveCount(0);
  } finally {
    await context.close();
  }

  // The desk helper sets role authenticated and the supplied user's claims, then rolls back.
  const [actor] = await sql<{ user_id: string }>(
    "select user_id from public.practitioners where studio_id = $1 and id = $2 and role = 'practitioner' and active",
    [seed.studioId, member.practitionerId],
  );
  const report = await asAuthenticatedUser(actor.user_id, db =>
    db.query("select count(*) from public.owner_sms_renewals($1, null, 51)", [seed.studioId]));
  expect(report.ok ? "allowed" : report.code).toBe("42501");
  const grants = await asAuthenticatedUser(actor.user_id, async db => {
    const result = await db.query(
      `select has_function_privilege(current_user, 'public.sms_renewal_context(uuid,uuid,text,text,jsonb,text[])', 'execute') as context,
              has_function_privilege(current_user, 'public.renew_appointment_sms_consent(uuid,uuid,text,text,jsonb,text[],uuid,text,text,text,uuid)', 'execute') as consent`,
    );
    return result.rows;
  });
  expect(grants.ok && grants.value).toEqual([{ context: false, consent: false }]);
});
