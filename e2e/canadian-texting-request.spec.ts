import { test, expect, type Browser, type Locator, type Page } from "@playwright/test";
import { seedE2eStudio, seedOperatorAuthUser, setStudioOnboardingV2Enabled, sql, type E2eSeed } from "./helpers/seed";
import { bookAppointment, loginAsOwner } from "./helpers/flows";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { askForSharedNumber, liveSenders, setStudioCountry, TEXTING_SETUP as SETUP } from "./helpers/texting";

const REQUESTS = "/admin/texting-requests";

async function seedCanadianStudio(): Promise<E2eSeed> {
  const s = await seedE2eStudio(undefined, { booking: "legacy" });
  await setStudioCountry(s.studioId, "CA");
  return s;
}

async function setPause(studioId: string, pause: boolean): Promise<void> {
  const [row] = await sql<{ result: string }>(
    `select public.set_studio_sms_pause($1, $2, 'e2e-operator', 'synthetic pause of a browser test') as result`,
    [studioId, pause],
  );
  expect(row!.result).toBe(pause ? "paused" : "resumed");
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

test.describe("A Canadian studio that asked for Hone's shared number (made-up data, fake provider)", () => {
  test("asked, refused while paused, approved, on for that studio only, and paused again", async ({ page, browser }) => {
    test.setTimeout(180_000);
    const [asking, other] = [await seedCanadianStudio(), await seedCanadianStudio()];
    await loginAsOwner(page, asking);
    await askForSharedNumber(page);
    await expect(page.getByTestId("texting-settings"), "no texting before the approval").toHaveCount(0);

    await page.goto(REQUESTS);
    await expect(page.getByRole("heading", { name: /texting requests/i }), "a studio owner is not a Hone admin").toHaveCount(0);
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);

    const admin = await signedInPage(browser, signInAsHoneAdmin);
    await admin.goto(REQUESTS);
    const request = requestOf(admin, asking);
    await expect(request.getByText("help@harness.local")).toBeVisible();
    await expect(request.getByText("The studio can text from the shared number as soon as you approve.")).toBeVisible();
    await expect(requestOf(admin, other), "a studio that did not ask is not listed").toHaveCount(0);

    await setPause(asking.studioId, true);
    await request.getByRole("button", { name: "Approve" }).click();
    await expect(answer(admin)).toHaveText(/^Not approved\. Texting is paused for this studio/);
    await expect(request, "the request still waits").toBeVisible();
    await setPause(asking.studioId, false);
    await request.getByRole("button", { name: "Approve" }).click();
    await expect(answer(admin)).toHaveText("Approved. The studio can text from the shared number, and its owner has a notice.");
    await expect(request).toHaveCount(0);

    await page.goto(SETUP);
    const card = page.getByTestId("texting-settings");
    await expect(card).toHaveAttribute("data-texting-status", "on");
    await expect(card.getByRole("heading", { name: "Texting enabled" })).toBeVisible();
    for (const [name, on] of [["Booking confirmations", "true"], ["24-hour reminders", "true"], ["2-hour reminders", "false"]] as const) {
      await expect(card.getByRole("button", { name }), "the approval switched on what the owner chose").toHaveAttribute("aria-pressed", on);
    }

    const otherOwner = await signedInPage(browser, (p) => loginAsOwner(p, other));
    await otherOwner.goto(SETUP);
    await expect(otherOwner.getByTestId("shared-number-setup").getByRole("button", { name: "Continue" }), "a studio without a request may ask").toBeVisible();
    await expect(otherOwner.getByTestId("sender-picker"), "and is offered no number of its own").toHaveCount(0);
    await expect(otherOwner.getByTestId("texting-settings")).toHaveCount(0);

    await setPause(asking.studioId, true);
    await page.reload();
    await expect(card).toHaveAttribute("data-texting-status", "paused");
    await expect(card.getByRole("heading", { name: "Texting is paused. Contact Hone support." })).toBeVisible();

    await admin.context().close();
    await otherOwner.context().close();
  });

  test("declined with a reason: the owner has no texting, reads why, and asks again", async ({ page, browser }) => {
    test.setTimeout(120_000);
    const s = await seedCanadianStudio();
    await loginAsOwner(page, s);
    await askForSharedNumber(page);

    const admin = await signedInPage(browser, signInAsHoneAdmin);
    await admin.goto(REQUESTS);
    await requestOf(admin, s).getByLabel(/Reason to decline/).fill("Use the name clients know.");
    await requestOf(admin, s).getByRole("button", { name: "Decline" }).click();
    await expect(answer(admin)).toHaveText("Declined. The owner has a notice and sees your reason.");
    await expect(requestOf(admin, s)).toHaveCount(0);

    await page.goto(SETUP);
    const again = page.getByTestId("shared-number-setup");
    await expect(again.getByText("Use the name clients know.")).toBeVisible();
    await expect(page.getByTestId("texting-settings")).toHaveCount(0);
    await again.getByLabel(/Studio name/).fill("Maple Studio");
    await again.locator("input[name=consentClientsOptIn]").check();
    await again.locator("input[name=consentSharedNumber]").check();
    await again.getByRole("button", { name: "Continue" }).click();
    await again.getByRole("button", { name: "Request approval" }).click();
    await expect(page.getByTestId("request-submitted")).toBeVisible();
    await admin.goto(REQUESTS);
    await expect(requestOf(admin, s).getByText("Maple Studio", { exact: true })).toBeVisible();
    await admin.context().close();
  });
});

test("a Canadian studio finishes its setup and takes bookings while its request waits for Hone", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const s = await seedCanadianStudio();
  await sql(
    `insert into public.consent_form_templates (studio_id, title, description, body, form_type, version, status, is_live)
     values ($1, 'Treatment consent', 'E2E treatment consent', 'E2E treatment consent body', 'treatment_consent', 1, 'active', true)`,
    [s.studioId],
  );
  await loginAsOwner(page, s);
  await askForSharedNumber(page);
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
  expect(await liveSenders(s.studioId), "nothing of this made a number").toEqual([]);
  await page.goto(SETUP);
  await expect(page.getByTestId("request-submitted")).toBeVisible();
});
