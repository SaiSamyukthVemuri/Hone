import { test, expect, type Browser, type Locator, type Page } from "@playwright/test";
import { seedE2eStudio, seedOperatorAuthUser, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";

const SETUP = "/settings/integrations/text-messaging";
const REQUESTS = "/admin/texting-requests";

async function seedCanadianStudio(): Promise<E2eSeed> {
  const s = await seedE2eStudio();
  await sql(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1,'CA','cad','operator','synthetic Canadian texting browser fixture')`,
    [s.studioId],
  );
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

async function askForTexting(page: Page): Promise<void> {
  await page.goto(SETUP);
  const setup = page.getByTestId("shared-number-setup");
  await expect(setup.getByRole("heading", { name: "Your number" })).toBeVisible();
  await setup.getByRole("button", { name: "Continue" }).click();
  await setup.getByLabel(/Studio name/).fill("E2E Studio");
  await setup.getByLabel(/Support email or phone/).fill("help@harness.local");
  await setup.locator("input[name=consentClientsOptIn]").check();
  await setup.locator("input[name=consentSharedNumber]").check();
  await setup.getByRole("button", { name: "Continue" }).click();
  await setup.getByRole("button", { name: "Request approval" }).click();
  await expect(page.getByTestId("request-submitted").getByRole("heading", { name: "Request submitted" })).toBeVisible();
}

const requestOf = (admin: Page, s: E2eSeed): Locator => admin.getByRole("region", { name: s.studioName, exact: true });
const answer = (admin: Page): Locator => admin.getByTestId("texting-request-notice");

test.describe("A Canadian studio asks for Hone's shared number (made-up data, fake provider)", () => {
  test("asked, refused while paused, approved, on for that studio only, and paused again", async ({ page, browser }) => {
    test.setTimeout(180_000);
    const [asking, other] = [await seedCanadianStudio(), await seedCanadianStudio()];
    await loginAsOwner(page, asking);
    await askForTexting(page);
    await page.reload();
    await expect(page.getByTestId("request-submitted")).toBeVisible();
    await expect(page.getByTestId("texting-settings"), "no texting before the approval").toHaveCount(0);

    const refused = await page.goto(REQUESTS);
    expect(refused?.status(), "a studio owner is not a Hone admin").toBe(404);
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
    const confirmations = card.getByRole("button", { name: "Booking confirmations" });
    if ((await confirmations.getAttribute("aria-pressed")) === "false") {
      await confirmations.click();
      await expect(card.getByText("Booking confirmations on. Saved.")).toBeVisible();
    }
    await page.reload();
    await expect(card.getByRole("heading", { name: "Texting enabled" })).toBeVisible();
    await expect(confirmations).toHaveAttribute("aria-pressed", "true");

    const otherOwner = await signedInPage(browser, (p) => loginAsOwner(p, other));
    await otherOwner.goto(SETUP);
    await expect(otherOwner.getByTestId("shared-number-setup"), "the other studio still has to ask").toBeVisible();
    await expect(otherOwner.getByTestId("texting-settings")).toHaveCount(0);

    await setPause(asking.studioId, true);
    await page.reload();
    await expect(card).toHaveAttribute("data-texting-status", "paused");
    await expect(card.getByRole("heading", { name: "Texting is paused. Contact Hone support." })).toBeVisible();

    await admin.context().close();
    await otherOwner.context().close();
  });

  test("declined with a reason: the owner reads it, has no texting, and can ask again", async ({ page, browser }) => {
    test.setTimeout(120_000);
    const s = await seedCanadianStudio();
    await loginAsOwner(page, s);
    await askForTexting(page);

    const admin = await signedInPage(browser, signInAsHoneAdmin);
    await admin.goto(REQUESTS);
    await requestOf(admin, s).getByLabel(/Reason to decline/).fill("Use the name clients know.");
    await requestOf(admin, s).getByRole("button", { name: "Decline" }).click();
    await expect(answer(admin)).toHaveText("Declined. The owner has a notice and sees your reason.");
    await expect(requestOf(admin, s)).toHaveCount(0);

    await page.goto(SETUP);
    await expect(page.getByTestId("changes-needed")).toContainText("Use the name clients know.");
    await expect(page.getByTestId("shared-number-setup").getByRole("button", { name: "Continue" })).toBeVisible();
    await expect(page.getByTestId("texting-settings")).toHaveCount(0);
    await admin.context().close();
  });
});
