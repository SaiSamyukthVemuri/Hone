import { test, expect, type Browser, type Locator, type Page } from "@playwright/test";
import { seedE2eStudio, seedOperatorAuthUser, setStudioOnboardingV2Enabled, sql, type E2eSeed } from "./helpers/seed";
import { bookAppointment, loginAsOwner } from "./helpers/flows";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { askedForSharedNumber, liveSenders, setStudioCountry, TEXTING_SETUP as SETUP } from "./helpers/texting";

const REQUESTS = "/admin/texting-requests";

async function seedCanadianStudio(): Promise<E2eSeed> {
  const s = await seedE2eStudio(undefined, { booking: "legacy" });
  await setStudioCountry(s.studioId, "CA");
  return s;
}

async function signedInPage(browser: Browser, signIn: (page: Page) => Promise<void>): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signIn(page);
  return page;
}

async function signInAsHoneAdmin(page: Page): Promise<void> {
  const { email } = await seedOperatorAuthUser();
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  const link = await waitForMagicLink(email, E2E_APP_ORIGIN, { excludeIds: seen });
  await expect(page.getByText("Check your email.")).toBeVisible({ timeout: 20_000 });
  await page.goto(link);
}

const requestOf = (admin: Page, s: E2eSeed): Locator => admin.getByRole("region", { name: s.studioName, exact: true });
const answer = (admin: Page): Locator => admin.getByTestId("texting-request-notice");

const CLOSED = "Text messages aren't available for your studio yet. Your emails still go out.";

async function expectNoTexting(page: Page): Promise<void> {
  await page.goto(SETUP);
  await expect(page.getByTestId("setup-closed")).toHaveText(CLOSED);
  for (const id of ["sender-picker", "shared-number-setup", "request-submitted", "texting-settings"]) await expect(page.getByTestId(id), id).toHaveCount(0);
  await expect(page.getByRole("button", { name: /reminder/i }), "no emails about setting texts up to stop").toHaveCount(0);
}

const requestStatus = async (studioId: string) =>
  (await sql<{ status: string }>(`select status from public.studio_sms_shared_number_requests where studio_id = $1`, [studioId])).map((r) => r.status);

test("a Canadian studio's request can't be approved in Admin, only declined, and the studio goes on by email", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const [asking, other] = [await seedCanadianStudio(), await seedCanadianStudio()];
  await askedForSharedNumber(asking);
  await loginAsOwner(page, asking);
  await expectNoTexting(page);
  await page.goto(REQUESTS);
  await expect(page.getByTestId("texting-request"), "a studio owner is not a Hone admin").toHaveCount(0);

  const admin = await signedInPage(browser, signInAsHoneAdmin);
  await admin.goto(REQUESTS);
  const request = requestOf(admin, asking);
  await expect(request.getByText("help@harness.local")).toBeVisible();
  await expect(request.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(admin.getByText("There is no shared number for further Canadian studios yet", { exact: false })).toBeVisible();
  await expect(requestOf(admin, other), "a studio that did not ask is not listed").toHaveCount(0);

  await request.getByLabel(/Reason to decline/).fill("Not available yet.");
  await request.locator('input[name="decision"]').evaluate((input: HTMLInputElement) => { input.value = "approved"; });
  await request.getByRole("button", { name: "Decline" }).click();
  await expect(answer(admin), "a changed page can't approve it either").toHaveText(/^Not approved\. The only shared number belongs to a studio that already texts/);
  expect(await requestStatus(asking.studioId)).toEqual(["awaiting_approval"]);

  await admin.goto(REQUESTS);
  await requestOf(admin, asking).getByLabel(/Reason to decline/).fill("Not available yet.");
  await requestOf(admin, asking).getByRole("button", { name: "Decline" }).click();
  await expect(answer(admin)).toHaveText(/^Declined\. The owner gets no message/);
  await expect(requestOf(admin, asking)).toHaveCount(0);
  expect(await requestStatus(asking.studioId)).toEqual(["declined"]);
  await expectNoTexting(page);

  const mail = markResendLedger();
  const client = await (await browser.newContext()).newPage();
  await bookAppointment(client, asking);
  await expect.poll(() => readResendLedger(mail, { to: asking.clientEmail }).length, { message: "the client's booking still goes out by email", timeout: 30_000 }).toBeGreaterThan(0);
  await client.context().close();
  await admin.context().close();
});

test("a Canadian studio finishes its setup and takes bookings without texts", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const s = await seedCanadianStudio();
  await sql(
    `insert into public.consent_form_templates (studio_id, title, description, body, form_type, version, status, is_live)
     values ($1, 'Treatment consent', 'E2E treatment consent', 'E2E treatment consent body', 'treatment_consent', 1, 'active', true)`,
    [s.studioId],
  );
  await loginAsOwner(page, s);
  await setStudioOnboardingV2Enabled(s.studioId, true);

  await page.goto("/dashboard");
  const wizard = page.getByTestId("onboarding-wizard");
  await wizard.getByRole("button", { name: "Get started" }).click();
  await wizard.locator('select[name="timezone"]').selectOption("America/Toronto");
  await wizard.getByRole("button", { name: "Confirm timezone", exact: true }).click();
  const skip = wizard.getByRole("button", { name: "Skip for now" });
  for (const heading of ["Create your first service", "Set your availability", "Your booking page is live"]) {
    await expect(wizard.getByRole("heading", { name: heading })).toBeVisible();
    await wizard.getByRole("button", { name: "Continue" }).click();
  }
  await skip.click();
  await wizard.getByRole("button", { name: "Open calendar" }).click();
  await expect(page).toHaveURL(/\/calendar(?:\?|$)/);

  const client = await (await browser.newContext()).newPage();
  await bookAppointment(client, s);
  await client.context().close();
  expect(await liveSenders(s.studioId), "no number was taken").toEqual([]);
  await expectNoTexting(page);
});
