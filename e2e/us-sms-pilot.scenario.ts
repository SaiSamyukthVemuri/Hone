import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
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
