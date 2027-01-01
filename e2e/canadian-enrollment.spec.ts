import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { ACCEPTED_PLAN_SQL, OPEN_CANADA_SQL } from "@/tests/fixtures/shared-texting-sql";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV, isLoopbackUrl } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { seedE2eMember, seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { setStudioCountry, TEXTING_SETUP } from "./helpers/texting";
import { assertTwilioEgressFakeWired, markTwilioEgress, readTwilioEgress } from "./helpers/twilio-egress";

test.use({ trace: "off", screenshot: "off", video: "off" });

type Original = { is_open: boolean; opened: string | null; changed: string | null; changed_by: string | null; revision: string };

async function configure(operator: string, mode: "controlled" | "general", ids: string[]) {
  const result = await sql(`select public.configure_canadian_enrollment($1, $2::uuid[], enrollment_revision, $3) is not null as applied
    from public.shared_texting_switch`, [mode, ids, operator]);
  expect(result).toEqual([{ applied: true }]);
}

async function restore(operator: string, before: Original) {
  // Constraint: the exclusive local fixture started with no cohort and unchanged legacy enrollment.
  const restored = await sql(`with prior as (
    update public.shared_texting_switch
       set is_open = $2, first_opened_at = $3::timestamptz, changed_at = $4::timestamptz, changed_by = $5,
           enrollment_mode = 'legacy', enrollment_revision = $6, enrollment_changed_by = null, enrollment_changed_at = null
     where only_row and enrollment_changed_by = $1 returning first_opened_at
  ), members as (
    delete from public.canadian_texting_cohort where exists (select 1 from prior)
  ), first_opening as (
    delete from public.studios_made_before where moment = 'canada_opening' and exists (select 1 from prior where first_opened_at is null)
  ) select count(*)::int as n from prior`, [operator, before.is_open, before.opened, before.changed, before.changed_by, before.revision]);
  expect(restored).toEqual([{ n: 1 }]);
}

async function studio(day: boolean) {
  const seed = await seedE2eStudio(undefined, { booking: "legacy" });
  await sql(`update public.studios set send_confirmation_sms = false, send_24h_sms_reminders = $2,
    send_2h_sms_reminders = false, send_waitlist_invitation_sms = false where id = $1`, [seed.studioId, day]);
  await setStudioCountry(seed.studioId, "CA");
  await sql(ACCEPTED_PLAN_SQL, [seed.studioId]);
  return seed;
}

const switches = ({ studioId }: E2eSeed) => sql(`select send_confirmation_sms as confirmation, send_24h_sms_reminders as day,
  send_2h_sms_reminders as hours, send_waitlist_invitation_sms as waitlist from public.studios where id = $1`, [studioId]);
const evidence = ({ studioId }: E2eSeed) => sql(`select g.version, position('STOP to this number' in g.words) > 0 as stop_disclosed,
    exists (select 1 from public.practitioners p where p.studio_id = g.studio_id and p.role = 'owner' and p.active
      and p.user_id = g.agreed_by) as owner_agreed from public.studio_shared_texting_agreements g where studio_id = $1`, [studioId]);
const enrolled = [{ version: "shared_texting_agreement_v2", stop_disclosed: true, owner_agreed: true }];
const off = { confirmation: false, day: false, hours: false, waitlist: false };

test("only invited Canadian owners can enroll before general admission and every owner can withdraw during a hold",
  { tag: "@exclusive" }, async ({ page, browser, baseURL }, info) => {
    test.setTimeout(150_000);
    const env = info.config.webServer?.env;
    assertTwilioEgressFakeWired(env);
    if (!env || baseURL !== E2E_APP_ORIGIN || env.NEXT_PUBLIC_APP_ORIGIN !== E2E_APP_ORIGIN ||
        ![E2E_APP_ORIGIN, E2E_DB_URL, E2E_MAILPIT_URL, E2E_SUPABASE_URL].every(isLoopbackUrl) ||
        env.HONE_E2E_FAKE_RESEND !== "1" || !env.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_FAKE_RESEND_LEDGER !== E2E_WEB_SERVER_ENV.HONE_E2E_FAKE_RESEND_LEDGER ||
        env.HONE_E2E_TWILIO_EGRESS_LOG !== E2E_WEB_SERVER_ENV.HONE_E2E_TWILIO_EGRESS_LOG) {
      throw new Error("Canadian enrollment requires the isolated local browser server and fake transport logs.");
    }
    const sms = markTwilioEgress();
    const mail = markResendLedger();
    const [before] = await sql<Original>(`select is_open, first_opened_at::text as opened, changed_at::text as changed, changed_by,
      enrollment_revision::text as revision from public.shared_texting_switch where enrollment_mode = 'legacy'
      and not exists (select from public.canadian_texting_cohort)`);
    if (!before) throw new Error("This test requires an unconfigured local policy.");
    const operator = randomUUID();
    await configure(operator, "controlled", []);
    try {
      const first = await studio(true);
      await sql(OPEN_CANADA_SQL);
      const later = await studio(false);
      expect(await switches(first)).toEqual([{ ...off, day: true }]);
      expect(await switches(later)).toEqual([off]);
      await configure(operator, "controlled", [first.studioId]);

      const other = await browser.newContext({ baseURL });
      const staff = await browser.newContext({ baseURL });
      try {
        const second = await other.newPage();
        await loginAsOwner(second, later);
        await second.goto(TEXTING_SETUP);
        await expect(second.getByTestId("setup-closed")).toBeVisible();
        await expect(second.getByTestId("turn-on-texts")).toHaveCount(0);

        const member = await seedE2eMember(first);
        const practitioner = await staff.newPage();
        await loginByMagicLink(practitioner, member.email);
        await practitioner.goto(TEXTING_SETUP);
        await expect(practitioner.getByTestId("owner-only-denied")).toBeVisible();
        await expect(practitioner.getByTestId("turn-on-texts")).toHaveCount(0);

        await loginAsOwner(page, first);
        const offer = page.getByTestId("turn-on-texts");
        const accept = offer.getByRole("button", { name: "Turn on texts" });
        for (const route of ["/getting-started", TEXTING_SETUP, "/settings"]) {
          await page.goto(route);
          await expect(offer).toContainText("Your current choices are 24-hour reminders.");
          await expect(offer).toContainText("STOP to this number stops texts from every studio");
          await expect(offer.getByRole("link", { name: "SMS Terms" })).toHaveAttribute("href", "/sms-terms");
        }

        await configure(operator, "controlled", []);
        await configure(operator, "controlled", [first.studioId]);
        await accept.click();
        await expect(offer.getByRole("alert")).toContainText("offer has changed");
        expect(await evidence(first)).toEqual([]);
        await page.reload();
        await accept.click();
        await expect(page).toHaveURL(new URL(TEXTING_SETUP, E2E_APP_ORIGIN).href, { timeout: 20_000 });
        const saved = page.getByTestId("texting-settings");
        await expect(saved).toBeVisible();
        expect(await evidence(first)).toEqual(enrolled);
        expect(await evidence(later)).toEqual([]);
        expect(await switches(first)).toEqual([{ ...off, day: true }]);

        const confirmation = saved.getByRole("button", { name: "Booking confirmations" });
        const reminder = saved.getByRole("button", { name: "24-hour reminders" });
        await expect(confirmation).toBeEnabled();
        await sql("select public.set_studio_sms_pause($1, true, 'e2e-operator', 'Synthetic enrollment hold')", [first.studioId]);
        await confirmation.click();
        await expect(saved.getByRole("alert")).toContainText("couldn’t confirm");
        expect(await switches(first)).toEqual([{ ...off, day: true }]);
        await page.reload();
        await expect(confirmation).toBeDisabled();
        await expect(reminder).toBeEnabled();
        await reminder.click();
        await expect.poll(() => switches(first)).toEqual([off]);
        await expect(reminder).toBeDisabled();

        await configure(operator, "general", []);
        await second.reload();
        await expect(second.getByTestId("turn-on-texts")).toContainText("All text types are off");
        await second.getByRole("button", { name: "Turn on texts" }).click();
        await expect(second.getByTestId("turn-on-texts")).toHaveCount(0);
        await expect(second.getByTestId("texting-settings")).toBeVisible();
        expect(await evidence(later)).toEqual(enrolled);
        expect(await switches(later)).toEqual([off]);
        for (const seed of [first, later]) {
          expect(readResendLedger(mail, { to: seed.clientEmail }).length).toBe(0);
          expect(await sql("select count(*)::int as n from public.sms_outbound_messages where studio_id = $1", [seed.studioId])).toEqual([{ n: 0 }]);
        }
      } finally {
        await staff.close();
        await other.close();
      }
    } finally {
      await restore(operator, before);
      expect(readTwilioEgress(sms).filter((row) => row.kind !== "stop_read").length).toBe(0);
    }
  });
