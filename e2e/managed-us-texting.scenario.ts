import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { carrierAnswers, liveSenders, setStudioCountry, TEXTING_SETUP as SETUP } from "./helpers/texting";
import { assertTwilioEgressFakeWired, markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";
import { E2E_APP_ORIGIN, E2E_US_TOLL_FREE_STUDIO_ID } from "./helpers/local-env";
import { displayTextNumber } from "@/lib/sms/texting-overview";

// Constraint: use a fresh disposable stack because the test cannot reset permanent decisions.
type Studio = E2eSeed & { owner: string };
async function studio(): Promise<Studio> {
  const seed = await seedE2eStudio();
  expect(seed.studioId).not.toBe(E2E_US_TOLL_FREE_STUDIO_ID);
  await setStudioCountry(seed.studioId, "US");
  const owner = await sql<{ id: string }>(
    `select user_id as id from public.practitioners where studio_id=$1 and role='owner' and active`, [seed.studioId]);
  expect(owner).toHaveLength(1);
  return { ...seed, owner: owner[0]!.id };
}

async function paidPlan(s: Studio) {
  // Constraint: use only the disposable ledger and the local owner's verified magic-link session.
  const [attempt] = await sql<{ id: string }>(
    `select public.claim_hone_studio_plan($1,$2,'studio',gen_random_uuid(),'Test owner','US')->>'id' as id`, [s.owner, s.studioId]);
  expect(attempt?.id).toBeTruthy();
  await sql(`select public.apply_hone_billing_invoice('evt_'||$1::text,$1::uuid,$2,'studio',
    'cus_'||$1::text,'sub_'||$1::text,'in_'||$1::text,'initial_paid',now())`, [attempt!.id, s.owner]);
  expect(await sql("select status from public.hone_admin_subscriptions($1)", [s.studioId])).toEqual([{ status: "active" }]);
}

async function acceptedAgreement(s: Studio): Promise<string> {
  const [agreement] = await sql<{ id: string }>(`insert into public.hone_studio_agreements (
      studio_id, version, state, plan, practitioner_limit, receptionist_limit, arrangement, list_price_minor, statement,
      text_version, basis, sent_at, accepted_at, accepted_by, accepted_email, terms_version, privacy_version,
      created_by, created_by_email)
    select $1,1,'accepted','studio',3,1,'complimentary',9900,'{"headline":"Fixture","rows":[],"sentences":[]}'::jsonb,
      'fixture','owner_accepted',now(),now(),u.id,u.email,public.current_terms_version(),public.current_privacy_version(),
      gen_random_uuid(),'operator@harness.local'
    from auth.users u where u.id=$2 and u.email=$3 returning id`, [s.studioId, s.owner, s.ownerEmail]);
  expect(agreement?.id).toBeTruthy();
  return agreement!.id;
}

async function eligibility(s: Studio, stage: string, expected: string) {
  const rows = await sql("select public.us_texting_entitlement($1,$2,$3) as answer", [
    s.studioId, stage, stage === "send" ? null : s.owner,
  ]);
  expect(rows, stage).toEqual([{ answer: expected }]);
}

const switches = (s: Studio) => sql(`select send_confirmation_sms,send_24h_sms_reminders,send_2h_sms_reminders
  from public.studios where id=$1`, [s.studioId]);
const routed = (s: Studio) => sql("select count(*)::int as n from public.resolve_approved_studio_sms_sender($1)", [s.studioId]);
const purchases = (s: Studio) => sql("select count(*)::int as n from public.studio_number_purchases where studio_id=$1", [s.studioId]);
const accounts = (s: Studio) => sql("select count(*)::int as n from public.studio_twilio_accounts where studio_id=$1", [s.studioId]);

async function ownerNumber(page: Page, s: Studio, index: number) {
  const picker = page.getByTestId("sender-picker");
  await expect(picker.getByRole("heading", { name: "Choose your number" })).toBeVisible();
  expect(await accounts(s), "opening Settings alone creates nothing").toEqual([{ n: 0 }]);
  await picker.getByRole("button", { name: "Find numbers" }).click();
  await expect(picker.getByRole("radio")).toHaveCount(5);
  expect(await accounts(s)).toEqual([{ n: 1 }]);
  expect(await purchases(s)).toEqual([{ n: 0 }]);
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
  await picker.getByRole("button", { name: "Continue" }).click();
  await expect.poll(() => liveSenders(s.studioId), { timeout: 30_000 }).toEqual([
    expect.objectContaining({ phone_number: number, status: "awaiting_verification" }),
  ]);
  expect(await purchases(s)).toEqual([{ n: 1 }]);
  return number;
}

test("Managed US setup, gates, correction, launch and withdrawal in an isolated fake stack", async ({ page, context, baseURL }, info) => {
  test.setTimeout(180_000);
  expect(info.config.workers).toBe(1);
  expect(info.project.retries).toBe(0);
  expect(baseURL).toBe(E2E_APP_ORIGIN);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(E2E_APP_ORIGIN).hostname);
  const env = info.config.webServer?.env;
  assertTwilioEgressFakeWired(env);
  expect(env?.HONE_SMS_PROVISIONING_FAKE).toBe("allow");
  expect(env?.TWILIO_HONE_REGISTRATION_ENABLED).not.toBe("true");
  expect(env?.VERCEL_ENV).toBeFalsy();
  expect(await sql(`select not exists(select 1 from public.studios)
    and not exists(select 1 from public.us_texting_decisions)
    and not exists(select 1 from public.studio_number_purchases) as fresh`)).toEqual([{ fresh: true }]);
  const initialLimits = await sql("select numbers_per_day,numbers_held from public.texting_limit_settings");
  expect(initialLimits).toEqual([{ numbers_per_day: 5, numbers_held: 25 }]);
  const mark = markTwilioEgress();
  let inquiries = 0;
  // Security: deny every non-loopback request, including the hosted form, even in the browser.
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return route.continue();
    if (/(^|\.)withpersona\.com$/.test(url.hostname) && /inq_fake[0-9a-f]+/.test(url.href)) inquiries++;
    return route.abort();
  });
  const openSettings = async () => {
    await page.goto(SETUP);
    await expect(page.locator("[data-setup-view]")).toBeVisible();
  };
  const cleanCookies = await context.cookies();
  const paid = await studio();
  const sponsored = await studio();
  const agreement = await acceptedAgreement(sponsored);
  let revision = 0;
  const decide = async (action: string, s?: Studio, source?: string) => {
    const [row] = await sql<{ next: string }>(`select public.record_us_texting_decision(
      $1,$2,gen_random_uuid(),$3,'synthetic-browser',$4,$5,
      case when $5::uuid is not null then clock_timestamp()+interval '1 day' end
    )::text as next`, [revision, action, s?.studioId ?? null, source ? s!.owner : null, source ?? null]);
    expect(row?.next).toBe(String(++revision));
  };

  await decide("pilot");
  await decide("provision_pilot");
  await loginAsOwner(page, paid);
  await paidPlan(paid);
  await eligibility(paid, "setup", "out_of_scope");
  await openSettings();
  await expect(page.getByTestId("setup-closed")).toBeVisible();
  await expect(page.getByTestId("sender-picker")).toHaveCount(0);
  await decide("include", paid);
  await eligibility(paid, "setup", "paid");
  await openSettings();
  await expect(page.getByTestId("texting-funding")).toHaveText("Your paid Hone plan includes text setup.");
  const paidNumber = await ownerNumber(page, paid, 0);
  await eligibility(paid, "filing", "out_of_scope");
  await openSettings();
  await expect(page.getByTestId("setup-stopped")).toBeVisible();
  await expect(page.getByTestId("toll-free-verification")).toHaveCount(0);
  await decide("filing_pilot");
  await eligibility(paid, "filing", "paid");
  await openSettings();
  await expect(page.getByRole("heading", { name: "Request approval" })).toBeVisible();

  await page.goto("about:blank");
  await context.clearCookies();
  await context.addCookies(cleanCookies);
  await loginAsOwner(page, sponsored);
  await decide("all");
  await eligibility(sponsored, "setup", "out_of_scope");
  await decide("provision_all");
  await eligibility(sponsored, "setup", "no_plan");
  await openSettings();
  await expect(page.getByTestId("setup-closed")).toContainText("Texting requires an eligible plan.");
  await decide("sponsor", sponsored, agreement);
  await eligibility(sponsored, "setup", "sponsored");
  await openSettings();
  await expect(page.getByTestId("texting-funding")).toHaveText("Hone is sponsoring your studio’s text setup.");
  const number = await ownerNumber(page, sponsored, 2);
  expect(number).not.toBe(paidNumber);
  await eligibility(sponsored, "filing", "out_of_scope");
  await decide("provision_off");
  await decide("filing_all");
  await eligibility(sponsored, "purchase", "out_of_scope");
  await eligibility(sponsored, "filing", "sponsored");
  await openSettings();
  const form = page.getByTestId("toll-free-verification");
  await form.getByLabel("I work for myself").check();
  await form.getByRole("button", { name: "Open the approval form" }).click();
  await expect.poll(() => inquiries, { timeout: 20_000 }).toBeGreaterThan(0);
  await carrierAnswers(sponsored.studioId, "pending", null);
  await openSettings();
  await expect(page.getByRole("heading", { name: "Your request is being reviewed" })).toBeVisible();
  const until = new Date(Date.now() + 6 * 86_400_000).toISOString();
  await carrierAnswers(sponsored.studioId, "requires_information", "Carrier codes: 30498, 30499. Correct by " + until + ".");
  await decide("filing_off");
  await openSettings();
  await expect(page.locator('[data-setup-view="changes_needed"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Review and resubmit" })).toHaveCount(0);
  await decide("filing_all");
  await eligibility(sponsored, "correction", "sponsored");
  await openSettings();
  await expect(form.getByText("Changes needed")).toBeVisible();
  await expect(form.getByRole("radio")).toHaveCount(0);
  const prior = inquiries;
  await form.getByRole("button", { name: "Review and resubmit" }).click();
  await expect.poll(() => inquiries, { timeout: 20_000 }).toBeGreaterThan(prior);
  await carrierAnswers(sponsored.studioId, "pending", null);
  await carrierAnswers(sponsored.studioId, "approved", null);
  const [approved] = await liveSenders(sponsored.studioId);
  const activate = async () => sql("select public.activate_verified_studio_sms_sender($1,$2,$3) as r", [
    sponsored.studioId, approved!.id, number,
  ]);
  const saved = await switches(sponsored);
  await decide("launch_pilot");
  await eligibility(sponsored, "launch", "out_of_scope");
  expect(await activate()).toEqual([{ r: "launch_held" }]);
  expect(await switches(sponsored)).toEqual(saved);
  expect(await routed(sponsored)).toEqual([{ n: 0 }]);
  await openSettings();
  await expect(page.locator('[data-setup-view="ready"]')).toHaveCount(0);
  await decide("launch_all");
  await eligibility(sponsored, "send", "sponsored");
  expect(await activate()).toEqual([{ r: "activated" }]);
  expect(await routed(sponsored)).toEqual([{ n: 1 }]);
  await openSettings();
  await expect(page.getByTestId("texting-settings").getByText(displayTextNumber(number)).first()).toBeVisible();
  await expect(page.getByText(displayTextNumber(paidNumber))).toHaveCount(0);
  const pause = async (stop: boolean) => sql("select public.set_studio_sms_pause($1,$2,'fixture','synthetic pause')", [sponsored.studioId, stop]);
  await pause(true);
  await eligibility(sponsored, "send", "paused");
  expect(await routed(sponsored)).toEqual([{ n: 0 }]);
  await openSettings();
  await expect(page.locator('[data-setup-view="stopped"]')).toBeVisible();
  await pause(false);
  await eligibility(sponsored, "send", "sponsored");
  await decide("revoke", sponsored);
  await eligibility(sponsored, "send", "sponsor_revoked");
  expect(await routed(sponsored)).toEqual([{ n: 0 }]);
  await openSettings();
  await expect(page.locator('[data-setup-view="ready"]')).toHaveCount(0);
  await expect(page.getByTestId("sender-picker")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Review and resubmit" })).toHaveCount(0);
  await expect(page.getByTestId("texting-settings").locator('button[aria-pressed="false"]:enabled')).toHaveCount(0);
  expect(await liveSenders(sponsored.studioId)).toEqual([{ id: approved!.id, phone_number: number, status: "active" }]);
  expect(await purchases(paid)).toEqual([{ n: 1 }]);
  expect(await purchases(sponsored)).toEqual([{ n: 1 }]);
  expect(await sql("select numbers_per_day,numbers_held from public.texting_limit_settings")).toEqual(initialLimits);
  expect(readTwilioEgress(mark), "no request to Twilio, including messages").toEqual([]);
});
