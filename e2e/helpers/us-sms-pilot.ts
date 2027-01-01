import { randomBytes, randomUUID } from "node:crypto";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { loginAsOwner } from "./flows";
import { isLoopbackUrl } from "./local-env";
import { seedE2eStudio, sql, type E2eSeed } from "./seed";
import { setStudioCountry, TEXTING_SETUP } from "./texting";

export async function localOnly(context: BrowserContext) {
  await context.route("**/*", route => isLoopbackUrl(route.request().url()) ? route.continue() : route.abort());
}

export async function setup(page: Page) {
  await page.goto(TEXTING_SETUP);
  await expect(page.locator("[data-setup-view]")).toBeVisible();
  await expect(page.getByTestId("sender-picker")).toHaveCount(0);
  await expect(page.getByTestId("toll-free-verification")).toHaveCount(0);
  await expect(page.locator('[data-texting-status="on"]')).toHaveCount(0);
  return page.getByTestId("us-sms-pilot");
}

export async function ownerOf(seed: E2eSeed) {
  const rows = await sql<{ id: string }>(
    "select user_id as id from public.practitioners where studio_id=$1 and role='owner' and active", [seed.studioId]);
  if (rows.length !== 1 || !rows[0]?.id) throw new Error("Missing unique synthetic owner.");
  return rows[0].id;
}

export const pilotSender = "+18335550142";
export const sid = (prefix: "AC" | "PN" | "MG" | "SM") => prefix + randomBytes(16).toString("hex");

// Constraint: the journal is permanent. Accept only a fresh stack or the fully withdrawn first case.
export async function newPilot(page: Page, bookingAccount = false) {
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
  await sql("insert into public.studio_twilio_accounts(studio_id,account_sid,state) values ($1,$2,'active')", [studioId,bookingAccount ? "AC" + "c".repeat(32) : sid("AC")]);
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

export function promisedWords(dayBefore: boolean) {
  const list = dayBefore ? "booking confirmations, 24-hour reminders, and 2-hour reminders" : "booking confirmations and 2-hour reminders";
  return [
    `This studio currently offers only ${list} by text. Changes, cancellations and waitlist texts aren’t included.`,
    `I agree to receive only ${list} by text from Fixture through Hone.`,
    "Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help.",
    "Consent is optional and is not required to book.",
  ];
}

export async function optionalConsent(page: Page, dayBefore: boolean) {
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
