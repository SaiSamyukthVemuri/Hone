import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash-core";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV, isLoopbackUrl } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { setStudioCountry, TEXTING_SETUP } from "./helpers/texting";
import { assertTwilioEgressFakeWired, markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

const view = { viewport: { width: 820, height: 1180 }, hasTouch: true, serviceWorkers: "block" as const };
test.use({ ...view, trace: "off", screenshot: "off", video: "off" });

async function localOnly(context: BrowserContext) {
  await context.route("**/*", route => isLoopbackUrl(route.request().url()) ? route.continue() : route.abort());
}

async function setup(page: Page) {
  await page.goto(TEXTING_SETUP);
  await expect(page.locator("[data-setup-view]")).toBeVisible();
  await expect(page.getByTestId("sender-picker")).toHaveCount(0);
  await expect(page.getByTestId("toll-free-verification")).toHaveCount(0);
  await expect(page.locator('[data-texting-status="on"]')).toHaveCount(0);
  return page.getByTestId("us-sms-pilot");
}

async function unchanged(seed: E2eSeed, owner: string, provisionOpen = false) {
  const { studioId } = seed;
  expect(await sql(`select send_confirmation_sms,send_24h_sms_reminders,send_2h_sms_reminders,
    send_waitlist_invitation_sms,send_confirmation_emails,send_24h_reminders,send_2h_reminders
    from public.studios where id=$1`, [studioId])).toEqual([{
    send_confirmation_sms: true, send_24h_sms_reminders: false, send_2h_sms_reminders: false,
    send_waitlist_invitation_sms: false, send_confirmation_emails: true, send_24h_reminders: false, send_2h_reminders: true,
  }]);
  expect(await sql(`select
    not exists(select 1 from public.hone_signup_attempts where studio_id=$1 or target_studio_id=$1 or user_id=$2) as no_checkout,
    not exists(select 1 from public.hone_studio_agreements where studio_id=$1) as no_agreement,
    not exists(select 1 from public.hone_admin_subscriptions($1)) as no_subscription,
    not exists(select 1 from public.studio_twilio_accounts where studio_id=$1) as no_account,
    not exists(select 1 from public.studio_number_purchases where studio_id=$1) as no_purchase,
    not exists(select 1 from public.studio_sms_senders where studio_id=$1) as no_sender,
    not exists(select 1 from public.studio_sms_sender_registrations where studio_id=$1) as no_filing,
    not exists(select 1 from public.studio_text_choices where studio_id=$1) as no_setup_choices,
    not exists(select 1 from public.sms_consent_events where studio_id=$1) as no_client_consent,
    not exists(select 1 from public.sms_outbound_messages where studio_id=$1) as no_text,
    not exists(select 1 from public.email_outbound_messages where studio_id=$1) as no_email`,
  [studioId,owner])).toEqual([{
    no_checkout: true, no_agreement: true, no_subscription: true, no_account: true, no_purchase: true,
    no_sender: true, no_filing: true, no_setup_choices: true, no_client_consent: true, no_text: true, no_email: true,
  }]);
  expect(await sql(`select bool_and(public.us_texting_entitlement($1, stage,
    case when stage='send' then null else $2::uuid end) is not distinct from
      case when $3::boolean and stage in ('setup','purchase') then 'sponsored' else 'out_of_scope' end) as exact_scope
    from unnest(array['setup','purchase','filing','launch','send']) as stages(stage)`, [studioId,owner,provisionOpen]))
    .toEqual([{ exact_scope: true }]);
}

async function ownerOf(seed: E2eSeed) {
  const rows = await sql<{ id: string }>(
    "select user_id as id from public.practitioners where studio_id=$1 and role='owner' and active", [seed.studioId]);
  if (rows.length !== 1 || !rows[0]?.id) throw new Error("Missing unique synthetic owner.");
  return rows[0].id;
}

// Constraint: append-only decisions require a single run on a fresh disposable stack.
test("Only the designated owner accepts and withdraws a limited US text offer without billing or activation",
  { tag: "@exclusive" }, async ({ baseURL, browser, context, page }, info) => {
    test.setTimeout(180_000);
    const env = info.config.webServer?.env;
    assertTwilioEgressFakeWired(env);
    if (!env || info.config.workers !== 1 || info.project.retries !== 0 || baseURL !== E2E_APP_ORIGIN ||
        env.NEXT_PUBLIC_APP_ORIGIN !== E2E_APP_ORIGIN || env.NEXT_PUBLIC_SUPABASE_URL !== E2E_SUPABASE_URL ||
        ![E2E_APP_ORIGIN,E2E_DB_URL,E2E_MAILPIT_URL,E2E_SUPABASE_URL].every(isLoopbackUrl) ||
        env.VERCEL_ENV || env.HONE_SMS_PROVISIONING_FAKE !== "allow" || env.TWILIO_HONE_REGISTRATION_ENABLED === "true" ||
        env.HONE_E2E_TWILIO_EGRESS_LOG !== E2E_WEB_SERVER_ENV.HONE_E2E_TWILIO_EGRESS_LOG ||
        env.HONE_E2E_FAKE_RESEND !== "1" || !env.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_FAKE_RESEND_LEDGER !== E2E_WEB_SERVER_ENV.HONE_E2E_FAKE_RESEND_LEDGER) {
      throw new Error("US sponsorship requires the isolated local stack and both fake transports.");
    }
    await localOnly(context);
    expect(await sql(`select not exists(select 1 from public.studios)
      and not exists(select 1 from public.us_texting_decisions)
      and not exists(select 1 from public.studio_number_purchases) as fresh`)).toEqual([{ fresh: true }]);
    const mark = markTwilioEgress();
    const mail = markResendLedger();
    const seed = await seedE2eStudio();
    const other = await seedE2eStudio();
    const staff = await seedE2eMember(seed);
    await setStudioCountry(seed.studioId, "US");
    await setStudioCountry(other.studioId, "US");
    await sql(`update public.studios set send_confirmation_sms=true,send_24h_sms_reminders=false,
      send_2h_sms_reminders=false,send_waitlist_invitation_sms=false,send_confirmation_emails=true,
      send_24h_reminders=false,send_2h_reminders=true where id=$1`, [seed.studioId]);
    await loginAsOwner(page, seed);
    const owner = await ownerOf(seed);
    expect(await sql("select public.us_texting_verified_owner($1,$2) as verified", [seed.studioId,owner]))
      .toEqual([{ verified: true }]);
    for (const [revision, action, studio] of [[0,"pilot",null],[1,"include",seed.studioId]] as const) {
      expect(await sql(`select public.record_us_texting_decision($1,$2,gen_random_uuid(),$3,
        'synthetic-operator',null,null,null)::int as revision`, [revision,action,studio])).toEqual([{ revision: revision + 1 }]);
    }
    await expect(await setup(page)).toHaveCount(0);
    const setupChoices = () => sql("select public.studio_text_choice($1) as choices", [seed.studioId]);
    expect(await setupChoices()).toEqual([{ choices: { open: true, chosen: null } }]);
    const grant = randomUUID();
    const expires = new Date(Date.now() + 2 * 3_600_000).toISOString();
    expect(await sql(`select public.record_us_sms_pilot('offer',$3,$1,$2,'synthetic-operator',$4,4) as result`,
      [seed.studioId,owner,grant,expires])).toEqual([{ result: "offered" }]);
    const receipt = async (state: "offered" | "accepted" | "revoked") => {
      expect(await sql(`select receipt->>'grant_id'=$3 as exact_grant,receipt-'grant_id' as details
        from (select public.read_us_sms_pilot($1,$2) as receipt) r`, [seed.studioId,owner,grant])).toEqual([{
        exact_grant: true, details: { state, max_parts: 4, expires_at: expires, terms_version: "us_sms_pilot_v1",
          confirmations: false, reminder_24h: state !== "offered", reminder_2h: false },
      }]);
      expect(await setupChoices()).toEqual([{ choices: { open: false, chosen: null } }]);
      expect(await sql("select public.choose_studio_texts($1,true,true,true) as result", [seed.studioId]))
        .toEqual([{ result: "not_open" }]);
      await unchanged(seed, owner);
    };

    await receipt("offered");
    const panel = await setup(page);
    await expect(panel.getByRole("heading", { name: "US text sponsorship offer" })).toBeVisible();
    await expect(panel.locator("dd").first()).toHaveText("4");
    await expect(panel.locator("time")).toHaveAttribute("datetime", expires);
    await expect(panel).toContainText("No subscription purchase is required");
    await expect(panel).toContainText("Accepting doesn’t buy a number, submit a carrier application or turn on texting.");
    await expect(panel).toContainText("Opt-outs always apply");
    await expect(panel).toContainText("Waitlist, cancellation and rescheduling texts aren’t covered");
    await expect(panel.getByRole("link", { name: "SMS Terms" })).toHaveAttribute("href", "/sms-terms");
    const boxes = panel.getByRole("checkbox");
    await expect(boxes).toHaveCount(4);
    for (const choice of await boxes.all()) await expect(choice).not.toBeChecked();
    const accept = panel.getByRole("button", { name: "Accept sponsorship" });
    await expect(accept).toBeDisabled();
    const agreement = panel.getByRole("checkbox", { name: /^I accept these limits/ });
    const reminders = panel.getByRole("checkbox", { name: "24-hour reminders" });
    const confirmations = panel.getByRole("checkbox", { name: "Booking confirmations" });
    await confirmations.check();
    await agreement.check();
    await expect(accept).toBeEnabled();
    await reminders.check();
    await expect(agreement).not.toBeChecked();
    await confirmations.uncheck();
    await expect(accept).toBeDisabled();
    await receipt("offered");
    await agreement.check();
    await accept.click();
    await expect(panel.getByRole("heading", { name: "US text sponsorship accepted" })).toBeVisible();
    await receipt("accepted");
    await page.reload();
    await expect(panel).toContainText("Choices on the receipt · 24-hour reminders");
    await expect(panel).toContainText("Agreement recorded");
    await expect(panel.locator("time")).toHaveAttribute("datetime", expires);
    await expect(panel.locator("dd").first()).toHaveText("4");
    await expect(boxes).toHaveCount(0);
    await expect(accept).toHaveCount(0);
    await expect(page.locator('[data-texting-status="on"], [data-testid="sender-picker"]')).toHaveCount(0);
    const markup = await panel.innerHTML();
    expect([owner,seed.studioId,grant,seed.ownerEmail].some(raw => markup.includes(raw))).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    // Constraint: expose setup on this disposable stack without searching for or ordering a number.
    const provisionGate = (revision: number, decision: "provision_pilot" | "provision_off") =>
      sql(`select public.record_us_texting_decision($1,$2,gen_random_uuid(),null,
        'synthetic-operator',null,null,null)::int as revision`, [revision,decision]);
    expect(await provisionGate(2, "provision_pilot")).toEqual([{ revision: 3 }]);
    await unchanged(seed, owner);
    expect(await sql(`select public.record_us_sms_pilot('provision',$3,$1,$2,
      'synthetic-operator',null,null) as result`, [seed.studioId,owner,grant])).toEqual([{ result: "recorded" }]);
    await page.reload();
    await expect(page.getByTestId("sender-picker").getByRole("heading", { name: "Choose your number" })).toBeVisible();
    await expect(page.getByTestId("texting-funding")).toHaveText("Hone is sponsoring your studio’s text setup.");
    await expect(panel).toContainText("Choices on the receipt · 24-hour reminders");
    await expect(page.getByTestId("text-kinds")).toHaveCount(0);
    await expect(page.getByTestId("text-kinds-card")).toHaveCount(0);
    await expect(page.locator('[data-texting-status="on"], [data-testid="toll-free-verification"]')).toHaveCount(0);
    await expect(page.getByTestId("texting-settings").getByRole("button", { name: "24-hour reminders" })).toBeDisabled();
    await expect(page.getByTestId("texting-settings").getByRole("button", { name: "Booking confirmations" })).toBeEnabled();
    expect(await sql("select public.choose_studio_texts($1,false,true,false) as result", [seed.studioId]))
      .toEqual([{ result: "not_open" }]);
    await unchanged(seed, owner, true);
    expect(await provisionGate(3, "provision_off")).toEqual([{ revision: 4 }]);
    await page.reload();
    await expect(page.getByTestId("sender-picker")).toHaveCount(0);
    await receipt("accepted");

    const colleague = await browser.newContext({ baseURL, ...view });
    const another = await browser.newContext({ baseURL, ...view });
    try {
      await localOnly(colleague);
      await localOnly(another);
      const member = await colleague.newPage();
      await loginByMagicLink(member, staff.email);
      await member.goto(TEXTING_SETUP);
      await expect(member.getByTestId("owner-only-denied")).toBeVisible();
      await expect(member.getByTestId("us-sms-pilot")).toHaveCount(0);
      const unrelated = await another.newPage();
      await loginAsOwner(unrelated, other);
      await expect(await setup(unrelated)).toHaveCount(0);
      expect(await sql("select public.read_us_sms_pilot($1,$2) as receipt", [seed.studioId,await ownerOf(other)]))
        .toEqual([{ receipt: { state: "unavailable" } }]);
    } finally {
      await colleague.close();
      await another.close();
    }

    await panel.getByRole("button", { name: "End sponsorship" }).click();
    await receipt("accepted");
    await panel.getByRole("button", { name: "Confirm withdrawal" }).click();
    await expect(panel.getByRole("heading", { name: "US text sponsorship ended" })).toBeVisible();
    await receipt("revoked");
    await page.reload();
    await expect(panel).toContainText("This offer no longer covers any texts");
    await expect(panel).toContainText("Choices on the receipt · 24-hour reminders");
    await expect(panel.getByRole("button")).toHaveCount(0);
    await expect(panel.getByRole("checkbox")).toHaveCount(0);
    expect(readTwilioEgress(mark).length).toBe(0);
    for (const { runId } of [seed,other]) expect(readResendLedger(mail, { runId }).length).toBe(0);
  });

const pilotSender = "+18335550142";
const pilotClient = "+12125550187";
const notifications = "/portal?view=notifications";
const sid = (prefix: "AC" | "PN" | "MG" | "SM") => prefix + randomBytes(16).toString("hex");

// Constraint: the journal is permanent. Accept only a fresh stack or the fully withdrawn first case.
async function newPilot(page: Page) {
  const [history] = await sql<{ revision: number }>(`select coalesce(max(revision),0)::int as revision
    from public.us_texting_decisions
    having not exists(select 1 from public.studio_number_purchases)
      and not exists(select 1 from public.studio_twilio_accounts)
      and not exists(select 1 from public.studio_sms_senders)
      and not exists(select 1 from public.clients)
      and ((count(*)=0 and not exists(select 1 from public.studios)
        and not exists(select 1 from public.us_sms_pilot_events))
      or (max(revision)=4 and bool_and(operator_ref='synthetic-operator')
        and array_agg(action order by revision)=array['pilot','include','provision_pilot','provision_off']
        and (select count(*)=2 and bool_and(owner_email like 'e2e-owner-%@harness.local') from public.studios)
        and (select count(distinct grant_id)=1 and array_agg(action order by action)=array['accept','offer','provision','withdraw']
             from public.us_sms_pilot_events)))`);
  if (!history) throw new Error("Missing isolated synthetic sponsorship history.");
  let revision = history.revision;
  const decide = async (action: string, studio: string | null = null) => {
    expect(await sql(`select public.record_us_texting_decision($1,$2,gen_random_uuid(),$3,
      'synthetic-operator',null,null,null)::int as n`, [revision,action,studio])).toEqual([{ n: revision + 1 }]);
    revision++;
  };
  const seed = await seedE2eStudio(undefined, { booking: "legacy" });
  const { studioId } = seed;
  await setStudioCountry(studioId, "US");
  await sql(`update public.studios set send_confirmation_sms=true, send_24h_sms_reminders=true,
    send_2h_sms_reminders=true, send_waitlist_invitation_sms=false, send_2h_reminders=true where id=$1`, [studioId]);
  await loginAsOwner(page, seed);
  const owner = await ownerOf(seed);
  if (revision === 0) await decide("pilot");
  await decide("include",studioId);
  const grant = randomUUID();
  expect(await sql(`select public.record_us_sms_pilot('offer',$1,$2,$3,'synthetic-operator',
    clock_timestamp()+interval '2 hours',4) as result`, [grant,studioId,owner])).toEqual([{ result: "offered" }]);
  const panel = await setup(page);
  for (const name of ["Booking confirmations", "24-hour reminders", "2-hour reminders"]) {
    await panel.getByRole("checkbox", { name, exact: true }).check();
  }
  await panel.getByRole("checkbox", { name: /^I accept these limits/ }).check();
  await panel.getByRole("button", { name: "Accept sponsorship" }).click();
  await expect(panel.getByRole("heading", { name: "US text sponsorship accepted" })).toBeVisible();
  expect(await sql(`select terms_version,confirmations,reminder_24h,reminder_2h,
      public.client_sms_scope(studio_id) as scope from public.us_sms_pilot_events
    where grant_id=$1 and studio_id=$2 and owner_user_id=$3 and action='accept'`, [grant,studioId,owner]))
    .toEqual([{ terms_version: "us_sms_pilot_v1", confirmations: true, reminder_24h: true, reminder_2h: true, scope: "closed" }]);
  const authorize = async (stage: "provision" | "filing" | "launch") => {
    await decide(stage + "_pilot");
    expect(await sql(`select public.record_us_sms_pilot($1,$2,$3,$4,'synthetic-operator',null,null) as result`,
      [stage,grant,studioId,owner])).toEqual([{ result: "recorded" }]);
  };

  // Constraint: use the same local-only synthetic sender records as the 0740 DB fixture.
  await authorize("provision");
  await sql("insert into public.studio_twilio_accounts(studio_id,account_sid,state) values ($1,$2,'active')", [studioId,sid("AC")]);
  const [claim] = await sql<{ result: string; claim_key: string; lease_generation: number; sender_id: string }>(
    "select result,claim_key,lease_generation,sender_id from public.claim_studio_sms_provisioning($1,$2,'US',null,$3)",
    [studioId,owner,pilotSender]);
  if (claim?.result !== "claimed") throw new Error("Synthetic sender claim failed.");
  expect(await sql(`select result from public.record_studio_sms_sender_owner_consent(
    $1,$2,'sms_sender_owner_consent_v12','Synthetic carrier disclosure','Synthetic opt in',true,true,
    'select','Fixture','help@harness.local')`, [studioId,owner])).toEqual([{ result: "recorded" }]);
  const lease = [studioId,claim.claim_key,claim.lease_generation];
  expect(await sql("select answer from public.allow_studio_number_purchase($1,$2,$3,true)",lease))
    .toEqual([{ answer: "allowed" }]);
  expect(await sql("select public.park_studio_sms_toll_free_for_verification($1,$2,$3,$4,$5,$6) as result",
    [...lease,pilotSender,sid("PN"),sid("MG")])).toEqual([{ result: "awaiting_verification" }]);
  await authorize("filing");
  await page.goto(TEXTING_SETUP);
  const review = page.getByTestId("pilot-consent-preview");
  await review.locator("summary").click();
  const example = review.getByRole("checkbox");
  await expect(example).toBeVisible();
  await expect(example).toBeDisabled();
  await expect(example).not.toBeChecked();
  await expect(example).not.toHaveAttribute("name", /.+/);
  for (const line of promisedWords(true)) await expect(review.getByText(line, { exact: true })).toBeVisible();
  await expect(page.locator('[data-texting-status="on"]')).toHaveCount(0);
  expect(await sql("select public.client_sms_scope($1) as scope", [studioId])).toEqual([{ scope: "closed" }]);
  const sender = [studioId,claim.sender_id,pilotSender];
  await sql(`insert into public.studio_sms_sender_registrations (studio_id,sender_id,phone_number,kind,status)
    values ($1,$2,$3,'toll_free_verification','approved')`, sender);
  await authorize("launch");
  expect(await sql("select public.activate_verified_studio_sms_sender($1,$2,$3) as result",sender))
    .toEqual([{ result: "activated" }]);
  expect(await sql(`select i.sms_display_name='Fixture' and i.sms_help_contact='help@harness.local' as identity_ok,
      public.us_texting_entitlement(i.studio_id,'send',null) as funding,
      (select count(*)=1 and bool_and(phone_number=$2) from public.resolve_approved_studio_sms_sender(i.studio_id)) as exact_route
    from public.studio_sms_identities i where i.studio_id=$1`, [studioId,pilotSender]))
    .toEqual([{ identity_ok: true, funding: "sponsored", exact_route: true }]);
  const scope = async () => (await sql(`select public.client_sms_scope($1) as choices`, [studioId]))[0]?.choices;
  expect(await scope()).toEqual({ confirmations: true, reminder_24h: true, reminder_2h: true });
  const closeGates = async () => {
    for (const action of ["launch_off", "filing_off", "provision_off"]) await decide(action);
    await decide("exclude",studioId);
  };
  return { seed, scope, closeGates };
}

function promisedWords(dayBefore: boolean) {
  const list = dayBefore ? "booking confirmations, 24-hour reminders, and 2-hour reminders" : "booking confirmations and 2-hour reminders";
  return [
    `This studio currently offers only ${list} by text. Changes, cancellations and waitlist texts aren’t included.`,
    `I agree to receive only ${list} by text from Fixture through Hone.`,
    "Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help.",
    "Consent is optional and is not required to book.",
  ];
}

async function optionalConsent(page: Page, dayBefore: boolean) {
  const checkbox = page.locator('input[name="sms_consent_checkbox"]');
  const label = page.locator("label").filter({ has: checkbox });
  await expect(checkbox).toBeVisible();
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).not.toBeChecked();
  await expect(checkbox).toHaveJSProperty("required", false);
  const lines = promisedWords(dayBefore);
  await expect(label.locator("span:not(:has(span))")).toHaveText([...lines, "Privacy Policy · Text messaging terms"]);
  for (const line of lines) await expect(label.getByText(line, { exact: true })).toBeVisible();
  for (const [name,href] of [["Privacy Policy","/privacy#appointment-text-messages"],["Text messaging terms","/sms-terms"]] as const) {
    const link = label.getByRole("link", { name, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href",href);
    await expect(link).toHaveAttribute("target","_blank");
    await expect(link).toHaveAttribute("rel","noopener noreferrer");
  }
  return checkbox;
}

async function openBooking(page: Page, seed: E2eSeed) {
  await page.goto(`/book/${seed.slug}`);
  await page.getByRole("button", { name: /new client/i }).click();
  await expect(page.getByLabel(/your name/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Book appointment", exact: true })).toBeEnabled();
}

async function enterClientPortal(page: Page, seed: E2eSeed, id: string) {
  await sql(`insert into public.clients(id,studio_id,name,phone,email,sms_consent_at,sms_consent_source)
    values ($1,$2,'Synthetic pilot renewal',$3,$4,'2026-01-03T10:00:00Z','public_booking')`,
  [id,seed.studioId,pilotClient,seed.clientEmail]);
  const token = randomBytes(32).toString("base64url");
  await sql(`insert into public.client_portal_magic_links(studio_id,client_id,email_normalized,token_hash,expires_at)
    select studio_id,id,normalized_email,$3,now()+interval '1 hour' from public.clients where studio_id=$1 and id=$2`,
  [seed.studioId,id,createHash("sha256").update(token).digest("hex")]);
  // Security: keep the one-use link out of Playwright step titles. The real verification action creates the session.
  await page.evaluate(key => window.location.assign("/portal/verify/" + key), token);
  await page.getByRole("button", { name: /continue to portal/i }).click();
  await expect.poll(() => new URL(page.url()).pathname === "/portal").toBe(true);
  await page.goto(notifications);
}

async function prepareAgreement(page: Page, seed: E2eSeed, id: string, dayBefore: boolean) {
  const panel = page.getByTestId("portal-sms-renewal");
  await expect(panel).toContainText("number ending in 0187");
  const markup = await panel.innerHTML();
  expect([seed.clientEmail,seed.studioId,id,pilotClient,pilotSender].some(value => markup.includes(value))).toBe(false);
  expect((await panel.innerText()).replace(/\D/g,"").includes(pilotClient.slice(-10))).toBe(false);
  const checkbox = await optionalConsent(page,dayBefore);
  const renew = panel.getByRole("button", { name: "Renew appointment texts" });
  await expect(renew).toBeDisabled();
  await checkbox.check();
  await expect(renew).toBeEnabled();
  return renew;
}

async function receipts(seed: E2eSeed, id: string) {
  return sql(`select e.purpose, e.source, e.wording_version, e.wording_text=$4 as exact_words,
      e.studio_id=$1 and e.client_id=$2 and e.phone_e164=$3 as scoped,
      b.event_id is not null as bound, e.phone_verified_at is null as unverified
    from public.sms_consent_events e left join public.sms_client_consent_bindings b
      on b.event_id=e.id and b.client_id=e.client_id
    where e.studio_id=$1 or e.client_id=$2 order by e.purpose::text`,
  [seed.studioId,id,pilotClient,promisedWords(false).join("\n")]);
}

test("A signed-in client renews only the sponsored appointment texts shown and STOP closes the next offer",
  { tag: "@exclusive" }, async ({ baseURL, browser, context, page }, info) => {
    test.setTimeout(180_000);
    const env = info.config.webServer?.env;
    assertTwilioEgressFakeWired(env);
    if (!env || info.config.workers !== 1 || info.project.retries !== 0 || baseURL !== E2E_APP_ORIGIN ||
        env.NEXT_PUBLIC_APP_ORIGIN !== E2E_APP_ORIGIN || env.NEXT_PUBLIC_SUPABASE_URL !== E2E_SUPABASE_URL ||
        ![E2E_APP_ORIGIN,E2E_DB_URL,E2E_MAILPIT_URL,E2E_SUPABASE_URL].every(isLoopbackUrl) ||
        env.VERCEL_ENV || env.HONE_SMS_PROVISIONING_FAKE !== "allow" || env.TWILIO_HONE_REGISTRATION_ENABLED === "true" ||
        env.TWILIO_HONE_SENDING_ENABLED !== "true" || env.TWILIO_HONE_ACCOUNT_SID !== E2E_WEB_SERVER_ENV.TWILIO_HONE_ACCOUNT_SID ||
        env.TWILIO_HONE_AUTH_TOKEN !== E2E_WEB_SERVER_ENV.TWILIO_HONE_AUTH_TOKEN ||
        env.HONE_E2E_TWILIO_EGRESS_LOG !== E2E_WEB_SERVER_ENV.HONE_E2E_TWILIO_EGRESS_LOG ||
        env.HONE_E2E_FAKE_RESEND !== "1" || !env.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_FAKE_RESEND_LEDGER !== E2E_WEB_SERVER_ENV.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.SMS_PHONE_HASH_KEYS !== E2E_WEB_SERVER_ENV.SMS_PHONE_HASH_KEYS ||
        env.SMS_PHONE_HASH_ACTIVE_KEY !== E2E_WEB_SERVER_ENV.SMS_PHONE_HASH_ACTIVE_KEY) {
      throw new Error("Personal consent requires the isolated sponsored stack with synthetic transports and hashes.");
    }
    const ring = ledgerPhoneArgs(pilotClient, E2E_WEB_SERVER_ENV);
    if (!ring.ok) throw new Error("Missing synthetic phone hashes.");
    const mark = markTwilioEgress();
    const mail = markResendLedger();
    await localOnly(context);
    const { seed, scope, closeGates } = await newPilot(page);
    const id = randomUUID();
    const visitor = await browser.newContext({ baseURL, ...view });
    try {
      await localOnly(visitor);
      const client = await visitor.newPage();
      await openBooking(client,seed);
      await optionalConsent(client,true);
      await enterClientPortal(client,seed,id);
      const panel = client.getByTestId("portal-sms-renewal");
      const sms = client.locator('[data-reminder^="sms_"]');
      const email = client.locator('[data-reminder="email_2h"]').getByRole("switch");
      const before = await prepareAgreement(client,seed,id,true);
      await expect(sms).toHaveCount(0);
      await expect(email).toBeChecked();
      expect(await receipts(seed,id)).toEqual([]);

      await page.goto(TEXTING_SETUP);
      const settings = page.getByTestId("texting-settings");
      const day = settings.getByRole("button", { name: "24-hour reminders", exact: true });
      await expect(day).toHaveAttribute("aria-pressed","true");
      await day.click();
      await expect(day).toHaveAttribute("aria-pressed","false");
      expect(await scope()).toEqual({ confirmations: true, reminder_24h: false, reminder_2h: true });
      await before.click();
      await expect(panel.getByRole("alert")).toContainText("This agreement is no longer available.");
      expect(await receipts(seed,id)).toEqual([]);

      await client.reload();
      const fresh = await prepareAgreement(client,seed,id,false);
      await fresh.click();
      await expect(panel.getByRole("status")).toHaveText("Agreement renewed. Your reminder settings stay the same. This doesn’t undo a STOP.");
      const accepted = ["appointment_confirmations","appointment_reminders"].map(purpose => ({
        purpose, source: "client_portal", wording_version: "appointment_sms_pilot_v1_5",
        exact_words: true, scoped: true, bound: true, unverified: true,
      }));
      expect(await receipts(seed,id)).toEqual(accepted);
      const current = async () => sql(`select
        public.sms_client_consent_version($1,$3,'appointment_confirmations',$2,null) as confirmation,
        public.sms_client_consent_version($1,$3,'appointment_reminders',$2,null) as reminder,
        public.sms_renewal_agreement($1,$2,$3) as agreement`, [seed.studioId,id,pilotClient]);
      const choices = { confirmation: "appointment_sms_pilot_v1_5", reminder: "appointment_sms_pilot_v1_5" };
      expect(await current()).toEqual([{ ...choices, agreement: "renewed" }]);
      const preferences = () => sql("select reminder,enabled from public.client_reminder_preferences where studio_id=$1 and client_id=$2",
        [seed.studioId,id]);
      expect(await preferences()).toEqual([]);
      await client.reload();
      const soon = client.locator('[data-reminder="sms_2h"]');
      await expect(soon.getByRole("switch")).toBeChecked();
      await expect(panel).toHaveCount(0);
      await expect(sms).toHaveCount(1);
      await soon.getByRole("switch").click();
      await expect(soon.getByRole("status")).toHaveText("Saved");
      expect(await preferences()).toEqual([{ reminder: "sms_2h", enabled: false }]);

      await day.click();
      await expect(day).toHaveAttribute("aria-pressed","true");
      expect(await scope()).toEqual({ confirmations: true, reminder_24h: true, reminder_2h: true });
      expect(await current()).toEqual([{ ...choices, agreement: "needed" }]);
      await client.reload();
      const expanded = await prepareAgreement(client,seed,id,true);
      await expect(client.locator('[data-reminder="sms_24h"]')).toHaveCount(0);
      await expect(soon.getByRole("switch")).toBeVisible();
      await expect(soon.getByRole("switch")).not.toBeChecked();
      expect(await sql("select public.record_sms_keyword($1,$2,'stop',$3,$4::jsonb,$5,$6::text[]) as result",
        [pilotSender,pilotClient,sid("SM"),JSON.stringify(ring.args.p_phone_hashes),ring.args.p_active_key_id,ring.args.p_key_ids]))
        .toEqual([{ result: "recorded" }]);
      await expanded.click();
      await expect(panel.getByRole("alert")).toContainText("This agreement is no longer available.");
      await client.reload();
      await expect(client.getByText("Texts are blocked for your number. Changing a reminder cannot undo STOP.", { exact: true })).toBeVisible();
      await expect(panel).toHaveCount(0);
      await expect(sms).toHaveCount(0);
      await expect(email).toBeChecked();
      expect(await preferences()).toEqual([{ reminder: "sms_2h", enabled: false }]);
      expect(await receipts(seed,id)).toEqual(accepted);
      expect(await sql(`select exists(select 1 from jsonb_array_elements(
        public.sms_send_permission_facts($1,$2,null,$3::jsonb,$4::text[])->'keywords'
      ) k where k->>'sender'=$5 and k->>'stop_stands'='true') as stopped`,
      [seed.studioId,pilotClient,JSON.stringify(ring.args.p_phone_hashes),ring.args.p_key_ids,pilotSender]))
        .toEqual([{ stopped: true }]);

      const owner = page.getByTestId("us-sms-pilot");
      await owner.getByRole("button", { name: "End sponsorship" }).click();
      await owner.getByRole("button", { name: "Confirm withdrawal" }).click();
      await expect(owner.getByRole("heading", { name: "US text sponsorship ended" })).toBeVisible();
      expect(await scope()).toBe("closed");
      await visitor.clearCookies();
      await openBooking(client,seed);
      await expect(client.locator('input[name="sms_consent_checkbox"]')).toHaveCount(0);
      expect(await receipts(seed,id)).toEqual(accepted);
      expect(await sql(`select not exists(select 1 from public.us_sms_pilot_events where action='reserve')
        and not exists(select 1 from public.appointments)
        and not exists(select 1 from public.sms_outbound_messages)
        and not exists(select 1 from public.email_outbound_messages) as no_dispatch`)).toEqual([{ no_dispatch: true }]);
    } finally {
      await visitor.close();
      await closeGates();
      expect(readTwilioEgress(mark).length).toBe(0);
      expect(readResendLedger(mail, { runId: seed.runId }).length).toBe(0);
    }
  });
