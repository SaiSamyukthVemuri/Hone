import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_SUPABASE_URL, E2E_US_TOLL_FREE_STUDIO_ID, E2E_WEB_SERVER_ENV, isLoopbackUrl } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { carrierAnswers, liveSenders, setStudioCountry, TEXTING_SETUP } from "./helpers/texting";
import { assertTwilioEgressFakeWired, markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

test.use({
  viewport: { width: 820, height: 1180 }, hasTouch: true, serviceWorkers: "block",
  trace: "off", screenshot: "off", video: "off",
});

async function ownerOf(seed: E2eSeed) {
  const rows = await sql<{ id: string }>(
    "select user_id as id from public.practitioners where studio_id=$1 and role='owner' and active", [seed.studioId]);
  if (rows.length !== 1 || !rows[0]?.id) throw new Error("Missing unique synthetic owner.");
  return rows[0].id;
}

// Keep the real fleet limits. A search may create a local account, never an order.
async function reviewSelection(page: Page, index: number) {
  const picker = page.getByTestId("sender-picker");
  await expect(picker.getByRole("heading", { name: "Choose your number" })).toBeVisible();
  await picker.getByRole("button", { name: "Find numbers" }).click();
  await expect(picker.getByRole("radio")).toHaveCount(5);
  const option = picker.getByRole("radio").nth(index);
  await option.check();
  const number = await option.inputValue();
  expect(number).toMatch(/^\+184455501\d\d$/);
  await picker.getByRole("button", { name: "Continue" }).click();
  await expect(picker.locator("input[name=testDestination]")).toHaveCount(0);
  await picker.getByLabel(/Studio name/).fill("E2E Studio");
  await picker.getByLabel(/Support email or phone/).fill("help@harness.local");
  await picker.locator("input[name=consentTestText]").check();
  await picker.locator("input[name=consentClientsOptIn]").check();
  return { number, submit: picker.getByRole("button", { name: "Continue" }) };
}

async function evidence(studio: string, owner: string) {
  const [record] = await sql(`select
    not exists(select 1 from public.hone_signup_attempts where studio_id=$1 or target_studio_id=$1 or user_id=$2) as no_checkout,
    not exists(select 1 from public.hone_studio_agreements where studio_id=$1) as no_agreement,
    not exists(select 1 from public.hone_admin_subscriptions($1)) as no_subscription,
    not exists(select 1 from public.studio_text_choices where studio_id=$1) as no_ordinary_choice,
    not exists(select 1 from public.sms_consent_events where studio_id=$1) as no_client_consent,
    not exists(select 1 from public.sms_outbound_messages) as no_text,
    not exists(select 1 from public.email_outbound_messages) as no_email,
    not exists(select 1 from public.us_sms_pilot_events where action='reserve') as no_usage,
    (select count(*)::int from public.studio_number_purchases where studio_id=$1) as orders,
    (select count(*)::int from public.studio_twilio_accounts where studio_id=$1) as accounts,
    (select count(*)::int from public.resolve_approved_studio_sms_sender($1)) as routes,
    (select count(*)::int from public.studio_sms_sender_registrations where studio_id=$1) as filings`,
  [studio, owner]);
  return record;
}

test("A US owner accepts sponsorship without billing and completes a limited fictional number review",
  { tag: "@exclusive" }, async ({ baseURL, context, page }, info) => {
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
    expect(await sql(`select not exists(select 1 from public.studios)
      and not exists(select 1 from public.us_texting_decisions)
      and not exists(select 1 from public.us_sms_pilot_events)
      and not exists(select 1 from public.studio_number_purchases) as fresh`)).toEqual([{ fresh: true }]);
    const fleet = () => sql("select numbers_per_day, numbers_held from public.texting_limit_settings");
    const defaults = [{ numbers_per_day: 5, numbers_held: 25 }];
    expect(await fleet()).toEqual(defaults);
    const mark = markTwilioEgress();
    const mail = markResendLedger();
    let inquiries = 0;
    // Security: deny every non-loopback request, including the hosted form, even in the browser.
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return route.continue();
      if (/(^|\.)withpersona\.com$/.test(url.hostname) && /inq_fake[0-9a-f]+/.test(url.href)) inquiries++;
      return route.abort();
    });
    const openSettings = async () => {
      await page.goto(TEXTING_SETUP);
      await expect(page.locator("[data-setup-view]")).toBeVisible();
    };
    let revision = 0;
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
    expect(studioId).not.toBe(E2E_US_TOLL_FREE_STUDIO_ID);
    const owner = await ownerOf(seed);
    const control = await seedE2eStudio();
    await setStudioCountry(control.studioId, "US");
    const isolated = async () => {
      expect(await sql(`select not exists(select 1 from public.studio_sms_senders where studio_id=$1)
        and not exists(select 1 from public.studio_twilio_accounts where studio_id=$1)
        and not exists(select 1 from public.studio_number_purchases where studio_id=$1)
        and not exists(select 1 from public.us_sms_pilot_events where studio_id=$1)
        and not exists(select 1 from public.resolve_approved_studio_sms_sender($1)) as untouched`, [control.studioId]))
        .toEqual([{ untouched: true }]);
    };
    const exact = async (accounts: number, orders: number, filings: number, routes: number) => {
      expect(await evidence(studioId, owner)).toEqual({
        no_checkout: true, no_agreement: true, no_subscription: true, no_ordinary_choice: true,
        no_client_consent: true, no_text: true, no_email: true, no_usage: true, accounts, orders, filings, routes,
      });
      await isolated();
    };
    const access = async (stage: string, expected: string) => {
      expect(await sql("select public.us_texting_entitlement($1,$2,$3) as answer", [
        studioId, stage, stage === "send" ? null : owner,
      ]), stage).toEqual([{ answer: expected }]);
    };
    const choices = () => sql(`select send_confirmation_sms,send_24h_sms_reminders,send_2h_sms_reminders,
      send_waitlist_invitation_sms,send_confirmation_emails,send_24h_reminders,send_2h_reminders
      from public.studios where id=$1`, [studioId]);
    const baseline = await choices();
    expect(baseline).toEqual([expect.objectContaining({
      send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true, send_waitlist_invitation_sms: false,
    })]);
    try {
      await decide("pilot");
      await decide("include",studioId);
      const grant = randomUUID();
      expect(await sql(`select public.record_us_sms_pilot('offer',$1,$2,$3,'synthetic-operator',
        clock_timestamp()+interval '2 hours',4) as result`, [grant,studioId,owner])).toEqual([{ result: "offered" }]);
      await openSettings();
      const panel = page.getByTestId("us-sms-pilot");
      await expect(page.getByTestId("sender-picker")).toHaveCount(0);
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
        await access(stage === "provision" ? "purchase" : stage, "out_of_scope");
        expect(await sql(`select public.record_us_sms_pilot($1,$2,$3,$4,'synthetic-operator',null,null) as result`,
          [stage,grant,studioId,owner])).toEqual([{ result: "recorded" }]);
      };
      await exact(0, 0, 0, 0);
      await authorize("provision");
      await openSettings();
      await expect(page.getByTestId("texting-funding")).toHaveText("Hone is sponsoring your studio’s text setup.");
      await access("purchase", "sponsored");
      const first = await reviewSelection(page, 0);
      await exact(1, 0, 0, 0);

      // Close provisioning between review and confirmation. A stale page cannot authorize an order.
      await decide("provision_off");
      await access("purchase", "out_of_scope");
      await first.submit.click();
      await expect(page.getByTestId("sender-picker").getByRole("alert")).toBeVisible();
      await exact(1, 0, 0, 0);
      expect(await liveSenders(studioId)).toEqual([]);
      expect(inquiries).toBe(0);
      await decide("provision_pilot");
      await openSettings();
      const next = await reviewSelection(page, 2);
      expect(next.number).not.toBe(first.number);
      await access("purchase", "sponsored");
      await next.submit.click();
      await expect.poll(() => liveSenders(studioId), { timeout: 30_000 }).toEqual([
        expect.objectContaining({ phone_number: next.number, status: "awaiting_verification" }),
      ]);
      const [sender] = await liveSenders(studioId);
      await exact(1, 1, 0, 0);
      expect(await choices()).toEqual(baseline);
      await decide("provision_off");
      await access("filing", "out_of_scope");
      await openSettings();
      const form = page.getByTestId("toll-free-verification");
      await expect(form).toHaveCount(0);
      expect(inquiries).toBe(0);

      await authorize("filing");
      await access("filing", "sponsored");
      await openSettings();
      const preview = page.getByTestId("pilot-consent-preview");
      await preview.locator("summary").click();
      await expect(preview.getByRole("checkbox")).toBeDisabled();
      await expect(preview.getByRole("checkbox")).not.toBeChecked();
      await expect(preview).toContainText("booking confirmations, 24-hour reminders, and 2-hour reminders");
      await expect(preview).toContainText("from E2E Studio through Hone.");
      await expect(preview).toContainText("Reply STOP to opt out or HELP for help.");
      await expect(preview).toContainText("Consent is optional and is not required to book.");
      await expect(form.getByRole("radio", { name: "My studio is a registered business or has an EIN", exact: true })).toBeVisible();
      await expect(form.getByRole("radio", { name: "I work for myself as a sole proprietor without an EIN", exact: true })).not.toBeChecked();
      await expect(form).toContainText("If you have an employer identification number (EIN), use the business name on your IRS letter.");
      await form.getByLabel("I work for myself").check();
      await form.getByRole("button", { name: "Open the approval form" }).click();
      await expect.poll(() => inquiries, { timeout: 20_000 }).toBeGreaterThan(0);
      await carrierAnswers(studioId, "pending", null);
      await openSettings();
      await expect(page.getByRole("heading", { name: "Your request is being reviewed" })).toBeVisible();
      const until = new Date(Date.now() + 6 * 86_400_000).toISOString();
      await carrierAnswers(studioId, "requires_information", "Carrier codes: 30498, 30499. Correct by " + until + ".");
      await decide("filing_off");
      await openSettings();
      await expect(page.locator('[data-setup-view="changes_needed"]')).toBeVisible();
      await expect(page.getByRole("button", { name: "Review and resubmit" })).toHaveCount(0);
      await decide("filing_pilot");
      await access("correction", "sponsored");
      await openSettings();
      await expect(form.getByText("Changes needed")).toBeVisible();
      await expect(form.getByRole("radio")).toHaveCount(0);
      const prior = inquiries;
      await form.getByRole("button", { name: "Review and resubmit" }).click();
      await expect.poll(() => inquiries, { timeout: 20_000 }).toBeGreaterThan(prior);
      await carrierAnswers(studioId, "pending", null);
      await carrierAnswers(studioId, "approved", null);
      await exact(1, 1, 1, 0);
      const activate = () => sql("select public.activate_verified_studio_sms_sender($1,$2,$3) as result",
        [studioId, sender!.id, next.number]);
      await access("launch", "out_of_scope");
      expect(await activate()).toEqual([{ result: "launch_held" }]);
      await exact(1, 1, 1, 0);

      await authorize("launch");
      await access("launch", "sponsored");
      expect(await activate()).toEqual([{ result: "activated" }]);
      await access("send", "sponsored");
      const scope = () => sql("select public.client_sms_scope($1) as choices", [studioId]);
      expect(await scope()).toEqual([{ choices: { confirmations: true, reminder_24h: true, reminder_2h: true } }]);
      expect(await choices()).toEqual(baseline);
      await exact(1, 1, 1, 1);
      expect(await sql(`select count(*)=1 and bool_and(s.id=$2 and s.phone_number=$3
        and o.outcome='bound' and o.ordered_at>=e.recorded_at and b.allowed_at>=e.recorded_at) as exact_order
        from public.studio_sms_senders s join public.us_texting_number_orders o on o.claim_key=s.provisioning_claim_key
        join public.studio_number_purchases b on b.claim_key=o.claim_key and b.studio_id=s.studio_id
        join public.us_sms_pilot_events e on e.studio_id=s.studio_id and e.action='accept' and e.grant_id=$4
        where s.studio_id=$1`, [studioId,sender!.id,next.number,grant])).toEqual([{ exact_order: true }]);
      await openSettings();
      await panel.getByRole("button", { name: "End sponsorship" }).click();
      await panel.getByRole("button", { name: "Confirm withdrawal" }).click();
      await expect(panel.getByRole("heading", { name: "US text sponsorship ended" })).toBeVisible();
      await access("send", "sponsor_revoked");
      await access("filing", "sponsor_revoked");
      expect(await scope()).toEqual([{ choices: "closed" }]);
      await openSettings();
      await expect(page.getByTestId("sender-picker")).toHaveCount(0);
      await expect(form).toHaveCount(0);
      await expect(page.locator('[data-texting-status="on"]')).toHaveCount(0);
      await exact(1, 1, 1, 0);
      expect(await liveSenders(studioId)).toEqual([{ id: sender!.id, phone_number: next.number, status: "active" }]);
      expect(await choices()).toEqual(baseline);
      expect(await sql(`select array_agg(action order by recorded_at) as events from public.us_sms_pilot_events
        where grant_id=$1`, [grant])).toEqual([{ events: ["offer","accept","provision","filing","launch","withdraw"] }]);
    } finally {
      expect(await fleet()).toEqual(defaults);
      expect(readTwilioEgress(mark).length).toBe(0);
      for (const { runId } of [seed, control]) expect(readResendLedger(mail, { runId }).length).toBe(0);
    }
  });
