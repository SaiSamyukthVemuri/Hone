import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { carrierAnswers, getOwnNumber, liveSenders, setStudioCountry, TEXTING_SETUP as SETUP } from "./helpers/texting";
import { markTwilioEgress, readTwilioEgress, type TwilioEgressRecord } from "./helpers/twilio-egress";
import { E2E_US_TOLL_FREE_STUDIO_ID } from "./helpers/local-env";
import { displayTextNumber } from "@/lib/sms/texting-overview";
import { ACCEPTED_PLAN_SQL } from "@/tests/fixtures/shared-texting-sql";

const TOLL_FREE = /^\+1(800|833|844|855|866|877|888)\d{7}$/;

async function watchVerificationForm(page: Page): Promise<string[]> {
  const inquiries: string[] = [];
  await page.route(
    (url) => url.hostname === "withpersona.com" || url.hostname.endsWith(".withpersona.com"),
    async (route) => {
      const found = route.request().url().match(/inq_fake[0-9a-f]+/);
      if (found) inquiries.push(found[0]);
      await route.abort();
    },
  );
  return inquiries;
}

async function usStudio(): Promise<E2eSeed> {
    const existing = await sql<{ slug: string; name: string; owner_email: string }>(
      `select slug, name, owner_email from public.studios where id = $1`,
      [E2E_US_TOLL_FREE_STUDIO_ID],
    );
    const s = existing.length === 1
      ? ({ studioId: E2E_US_TOLL_FREE_STUDIO_ID, slug: existing[0]!.slug, studioName: existing[0]!.name, ownerEmail: existing[0]!.owner_email, runId: "rerun", serviceName: "", clientName: "", clientEmail: "" } as E2eSeed)
      : await seedE2eStudio(E2E_US_TOLL_FREE_STUDIO_ID);
    for (const step of [
      `update public.studio_sms_senders set status = 'releasing' where studio_id = $1 and status not in ('released', 'releasing')`,
      `update public.studio_sms_senders set status = 'released', released_at = now() where studio_id = $1 and status = 'releasing'`,
    ]) await sql(step, [s.studioId]);
    return s;
}

test.describe("A US studio's owner sets up texting with a number of its own (fake provider)", () => {
  test("details, one press for a number, verify, refused, sent again on the same number, and approved", async ({ page }) => {
    test.setTimeout(120_000);
    const s = await usStudio();
    await setStudioCountry(s.studioId, "US");
    await sql(ACCEPTED_PLAN_SQL, [s.studioId]);
    const egress = markTwilioEgress();
    const inquiries = await watchVerificationForm(page);
    await loginAsOwner(page, s);
    const plans = () => sql<{ status: string }>("select status from public.hone_admin_subscriptions($1)", [s.studioId]);
    if ((await plans()).length === 0) {
      // The setup invitation and the accepted complimentary arrangement cannot fund a purchase.
      await page.goto(SETUP);
      await expect(page.getByTestId("setup-closed")).toContainText("Texts come with a Hone plan.");
      await expect(page.getByTestId("sender-picker")).toHaveCount(0);
      expect(await liveSenders(s.studioId)).toEqual([]);
      // Fictional subscription in the disposable browser database. No provider call.
      await sql(`insert into public.hone_signup_attempts
        (id, user_id, plan, studio_name, owner_name, owner_email, state, customer_id, subscription_id, studio_id, payment_country)
        select gen_random_uuid(), p.user_id, 'studio', 'Browser studio', 'Browser owner', 'owner@harness.local',
               'paid', 'cus_browser_number', 'sub_browser_number', p.studio_id, 'US'
          from public.practitioners p where p.studio_id = $1 and p.role = 'owner' and p.active limit 1`, [s.studioId]);
    }
    expect(await plans()).toEqual([{ status: "active" }]);
    const chosen = await getOwnNumber(page, s.studioId);
    expect(chosen).toMatch(TOLL_FREE);

    await page.goto(SETUP);
    await expect(page.getByRole("heading", { name: "Request approval" })).toBeVisible();
    const verification = page.getByTestId("toll-free-verification");
    await verification.getByLabel("I work for myself").check();
    await verification.getByRole("button", { name: "Open the approval form" }).click();
    await expect.poll(() => inquiries.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);

    await carrierAnswers(s.studioId, "pending", null);
    await page.goto(SETUP);
    await expect(page.getByRole("heading", { name: "Your request is being reviewed" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open the approval form" })).toHaveCount(0);

    const lastDay = new Date(Date.now() + 6 * 86_400_000).toISOString();
    await carrierAnswers(s.studioId, "requires_information", `Carrier codes: 30498, 30499. Correct by ${lastDay}.`);
    await page.goto(SETUP);
    await expect(verification.getByText("Changes needed")).toBeVisible();
    await expect(verification.getByText("The way you described collecting client consent doesn't match the example you provided.", { exact: false })).toBeVisible();
    await expect(verification.getByText(/^Send your changes by /)).toBeVisible();
    await expect(verification.getByText("Codes 30498, 30499")).toBeVisible();
    await expect(verification.getByRole("link", { name: /^30498/ })).toHaveAttribute("href", "https://www.twilio.com/docs/api/errors/30498");
    await expect(verification.getByRole("radio"), "a correction does not ask about the business again").toHaveCount(0);

    const before = inquiries.length;
    await verification.getByRole("button", { name: "Review and resubmit" }).click();
    await expect.poll(() => inquiries.length, { timeout: 20_000 }).toBeGreaterThan(before);

    expect(await liveSenders(s.studioId), "the resubmission keeps the same number and buys nothing new").toEqual([
      expect.objectContaining({ phone_number: chosen }),
    ]);

    await carrierAnswers(s.studioId, "pending", null);
    await page.goto(SETUP);
    await expect(page.getByRole("heading", { name: "Your request is being reviewed" })).toBeVisible();
    await expect(page.getByTestId("texting-settings"), "no texting before the approval").toHaveCount(0);

    await carrierAnswers(s.studioId, "approved", null);
    const [approved] = await liveSenders(s.studioId);
    const [live] = await sql<{ result: string }>(`select public.activate_verified_studio_sms_sender($1, $2, $3) as result`, [s.studioId, approved!.id, approved!.phone_number]);
    expect(live!.result).toBe("activated");
    await page.goto(SETUP);
    await expect(page.getByTestId("texting-settings").getByText(displayTextNumber(chosen)).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Open the approval form" })).toHaveCount(0);

    // Opening the page asks Twilio for its latest answer: first the key of the studio's account, then one read of the number. The fake network refuses both.
    const answerRead = (r: TwilioEgressRecord) => r.kind === "refused" && r.bodyBytes === 0 && /^\/2010-04-01\/Accounts\/\{sid\}(\/IncomingPhoneNumbers\.json)?$/.test(r.path ?? "");
    const provisioning = readTwilioEgress(egress).filter((r) => !/\/Messages\.json$/.test(r.path ?? "") && !answerRead(r));
    expect(provisioning, "no number search, purchase or verification reached Twilio").toEqual([]);
  });
});
