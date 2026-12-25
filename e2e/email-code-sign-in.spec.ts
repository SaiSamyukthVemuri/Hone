import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { waitForSignInMail, type SignInMail } from "./helpers/email-code";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { listMessageIds } from "./helpers/mail";
import { createLocalAuthUser, enableFrontDeskForE2e, insertBareStudio, insertMembershipInStudio, insertPendingInvite, sql } from "./helpers/seed";

// Sign-in codes and links must stay out of downloadable browser artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(180_000);

const T = 30_000;
// The page keeps sign-up closed unless the outer process opens self-serve checkout; nothing here pays.
const SIGNUP_OPEN = process.env.HONE_SELF_SERVE_CHECKOUT_ENABLED === "true";
const SHOTS = process.env.HONE_E2E_SCREENSHOT_DIR;
const DEVICES = [
  { name: "desktop", context: { viewport: { width: 1440, height: 900 } } },
  { name: "phone", context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
];
const PLANS = [{ key: "solo", label: "Solo", price: "$49 USD/month" }, { key: "studio", label: "Studio", price: "$99 USD/month" }];
const WRONG_CODE = /That code did not work/;

const address = (label: string) => `${label}-${randomUUID().slice(0, 8)}@harness.local`;
const otherCode = (code: string) => (code === "00000000" ? "11111111" : "00000000");
const field = (page: Page) => page.getByLabel("Sign-in code");
const heading = (page: Page) => page.getByText("Check your email.", { exact: true });

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}
async function noSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}
async function seedOwner(label: string, studios = 1) {
  const email = address(label);
  const userId = await createLocalAuthUser(email);
  for (let n = 0; n < studios; n += 1) await insertMembershipInStudio((await insertBareStudio(`${label}-${n}`)).studioId, userId, email);
  return email;
}
async function askForEmail(page: Page, email: string): Promise<SignInMail> {
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  return send(page, email);
}
async function send(page: Page, email: string): Promise<SignInMail> {
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: "Send magic link" }).click();
  await expect(heading(page)).toBeVisible({ timeout: T });
  return waitForSignInMail(email, seen);
}
async function enter(page: Page, code: string) {
  await field(page).fill(code);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}
async function enterElsewhere(browser: Browser, email: string, code: string): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.getByRole("button", { name: "Have a sign-in code?" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await enter(page, code);
  return { page, context };
}
async function join(page: Page) {
  await page.waitForURL(/\/accept-invitation/, { timeout: T });
  await page.getByLabel(/I agree to the current/).check();
  await page.getByRole("button", { name: /Join .* as/ }).click();
}

for (const device of DEVICES) {
  test.describe(device.name, () => {
    test.use(device.context);

    test("a returning owner signs in with the code on the Check your email screen", async ({ page, browser }) => {
      const email = await seedOwner("code-owner");
      const first = await askForEmail(page, email);
      await expect(page.getByText(email)).toBeVisible();
      await expect(page.getByText(/enter the eight-digit code here/)).toBeVisible();
      await noSidewaysScroll(page);
      await shot(page, `${device.name}-check-your-email`);
      await enter(page, otherCode(first.code));
      await expect(page.getByText(WRONG_CODE)).toBeVisible({ timeout: T });
      await expect(heading(page)).toBeVisible();
      await shot(page, `${device.name}-wrong-code`);

      await page.getByRole("button", { name: "Ask for a new email" }).click();
      await expect(page.locator("#login-email")).toHaveValue(email);
      await page.waitForTimeout(1_100);
      const second = await send(page, email);
      expect(second.code).not.toBe(first.code);
      await enter(page, first.code);
      await expect(page.getByText(WRONG_CODE)).toBeVisible({ timeout: T });
      await enter(page, `${second.code.slice(0, 4)} ${second.code.slice(4)}`);
      await page.waitForURL(/\/dashboard/, { timeout: T });

      const again = await enterElsewhere(browser, email, second.code);
      await expect(again.page.getByText(WRONG_CODE)).toBeVisible({ timeout: T });
      await again.page.goto(second.link);
      await expect(again.page).toHaveURL(/\/login/, { timeout: T });
      await again.context.close();
    });

    test("a returning owner signs in with the link, and the code is then spent", async ({ page, browser }) => {
      const email = await seedOwner("link-owner");
      const mail = await askForEmail(page, email);
      await page.goto(mail.link);
      await page.waitForURL(/\/dashboard/, { timeout: T });
      const again = await enterElsewhere(browser, email, mail.code);
      await expect(again.page.getByText(WRONG_CODE)).toBeVisible({ timeout: T });
      await again.context.close();
    });

    test("an invited practitioner joins the studio with the code", async ({ page }) => {
      const email = address("code-practitioner");
      const studio = await insertBareStudio("code-practitioner");
      await insertPendingInvite(studio.studioId, email);
      await enter(page, (await askForEmail(page, email)).code);
      await join(page);
      await page.waitForURL(/\/dashboard/, { timeout: T });
      expect(await sql("select role from public.practitioners where studio_id = $1 and lower(email) = $2", [studio.studioId, email])).toEqual([{ role: "practitioner" }]);
    });

    test("an invited practitioner joins the studio with the link", async ({ page }) => {
      const email = address("link-practitioner");
      const studio = await insertBareStudio("link-practitioner");
      await insertPendingInvite(studio.studioId, email);
      await page.goto((await askForEmail(page, email)).link);
      await join(page);
      await page.waitForURL(/\/dashboard/, { timeout: T });
      expect(await sql("select role from public.practitioners where studio_id = $1 and lower(email) = $2", [studio.studioId, email])).toEqual([{ role: "practitioner" }]);
    });

    test("an invited receptionist joins the desk with the code", async ({ page }) => {
      const email = address("code-desk");
      const studio = await insertBareStudio("code-desk");
      await enableFrontDeskForE2e(studio.studioId);
      await sql("insert into public.pending_invitations (studio_id, email, role, display_name) values ($1, $2, 'receptionist', 'Front desk')", [studio.studioId, email]);
      await enter(page, (await askForEmail(page, email)).code);
      await join(page);
      await page.waitForURL(/\/desk(?:\?|$)/, { timeout: T });
    });

    for (const plan of PLANS) {
      test(`a new ${plan.label} studio signs up with the code and keeps its plan`, async ({ page }) => {
        test.skip(!SIGNUP_OPEN, "sign-up is closed on this server");
        const email = address(`new-${plan.key}`);
        await page.goto(`/signup?plan=${plan.key}`);
        const ask = async () => {
          const seen = await listMessageIds(email);
          await page.getByLabel("Email address").fill(email);
          await page.getByRole("button", { name: /Send me a code|Send a new code|Resend/ }).click();
          return waitForSignInMail(email, seen);
        };
        const go = () => page.getByRole("button", { name: "Continue", exact: true }).click();
        const first = await ask();
        await expect(page.getByLabel("Email code")).toBeVisible({ timeout: T });
        await noSidewaysScroll(page);
        await shot(page, `${device.name}-sign-up-${plan.key}`);
        await page.getByLabel("Email code").fill(otherCode(first.code));
        await go();
        await expect(page.getByText("That code is invalid or expired. Try again or request a new code.")).toBeVisible({ timeout: T });
        await page.reload();
        await page.waitForTimeout(1_100);
        const second = await ask();
        await page.getByLabel("Email code").fill(first.code);
        await go();
        await expect(page.getByText("That code is invalid or expired. Try again or request a new code.")).toBeVisible({ timeout: T });
        await page.getByLabel("Email code").fill(second.code);
        await go();
        await page.waitForURL(new RegExp(`/no-access\\?plan=${plan.key}$`), { timeout: T });
        await expect(page.getByText(plan.price, { exact: true }).first()).toBeVisible();
        await shot(page, `${device.name}-next-step-${plan.key}`);
      });

      test(`a new ${plan.label} studio that opens the link instead keeps its plan`, async ({ page, browser }) => {
        test.skip(!SIGNUP_OPEN, "sign-up is closed on this server");
        const email = address(`link-${plan.key}`);
        const ask = async (on: Page) => {
          const seen = await listMessageIds(email);
          await on.getByLabel("Email address").fill(email);
          await on.getByRole("button", { name: /Send me a code|Send a new code|Resend/ }).click();
          return waitForSignInMail(email, seen);
        };
        await page.goto(`/signup?plan=${plan.key}`);
        const elsewhere = await browser.newContext(device.context);
        const other = await elsewhere.newPage();
        await other.goto((await ask(page)).link);
        await expect(other).toHaveURL(/\/signup\?/, { timeout: T });
        await expect(other.getByText("Choose your plan")).toBeVisible();
        await expect(other.getByText(/Ask for a new code and type it here/)).toBeVisible();
        await shot(other, `${device.name}-link-on-another-device-${plan.key}`);
        await elsewhere.close();
        await page.waitForTimeout(1_100);
        await page.reload();
        await page.goto((await ask(page)).link);
        await page.waitForURL(new RegExp(`/no-access\\?plan=${plan.key}$`), { timeout: T });
        await expect(page.getByText(plan.price, { exact: true }).first()).toBeVisible();
      });
    }
  });
}

test("the code works on another device than the one that asked for it", async ({ page, browser }) => {
  const email = await seedOwner("two-devices");
  const mail = await askForEmail(page, email);
  const other = await enterElsewhere(browser, email, mail.code);
  await other.page.waitForURL(/\/dashboard/, { timeout: T });
  await other.context.close();
});

test("a member of two studios signs in with the code and keeps both", async ({ page }) => {
  const email = await seedOwner("two-studios", 2);
  await enter(page, (await askForEmail(page, email)).code);
  await expect(page).not.toHaveURL(/\/login/, { timeout: T });
  expect(await sql("select 1 from public.practitioners where lower(email) = $1 and active", [email])).toHaveLength(2);
  await expect(page.getByText(/two-studios-0/).first()).toBeAttached({ timeout: T });
  await expect(page.getByText(/two-studios-1/).first()).toBeAttached({ timeout: T });
});

test("an expired code is refused and a new one works", async ({ page }) => {
  const email = await seedOwner("expired");
  const old = await askForEmail(page, email);
  await sql("update auth.users set recovery_sent_at = recovery_sent_at - interval '61 minutes' where email = $1", [email]);
  await enter(page, old.code);
  await expect(page.getByText(WRONG_CODE)).toBeVisible({ timeout: T });
  await page.getByRole("button", { name: "Ask for a new email" }).click();
  await enter(page, (await send(page, email)).code);
  await page.waitForURL(/\/dashboard/, { timeout: T });
});

test("a mail scanner that opens the link spends the code as well; a new email helps", async ({ page }) => {
  const email = await seedOwner("scanner");
  const mail = await askForEmail(page, email);
  expect((await fetch(mail.link, { redirect: "manual" })).status).toBeGreaterThanOrEqual(300);
  await enter(page, mail.code);
  await expect(page.getByText(WRONG_CODE)).toBeVisible({ timeout: T });
  await page.getByRole("button", { name: "Ask for a new email" }).click();
  await page.waitForTimeout(1_100);
  await enter(page, (await send(page, email)).code);
  await page.waitForURL(/\/dashboard/, { timeout: T });
});

test("a new studio whose link was opened by a mail scanner comes back to its plan and gets in with a new code", async ({ page }) => {
  test.skip(!SIGNUP_OPEN, "sign-up is closed on this server");
  const email = address("scanned-sign-up");
  const ask = async () => {
    const seen = await listMessageIds(email);
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Send me a code" }).click();
    return waitForSignInMail(email, seen);
  };
  await page.goto("/signup?plan=studio");
  const mail = await ask();
  expect((await fetch(mail.link, { redirect: "manual" })).status).toBeGreaterThanOrEqual(300);
  await page.goto(mail.link);
  await expect(page).toHaveURL(/\/signup\?/, { timeout: T });
  await expect(page.getByText("$99 USD/month")).toBeVisible();
  await expect(page.getByRole("button", { name: "Change plan" })).toBeVisible();
  await expect(page.getByText(/Ask for a new code and type it here/)).toBeVisible();
  await page.waitForTimeout(1_100);
  const fresh = await ask();
  await page.getByLabel("Email code").fill(fresh.code);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.waitForURL(/\/no-access\?plan=studio$/, { timeout: T });
});

test("a returning subscriber who opens the link from the sign-up page lands on the dashboard", async ({ page }) => {
  test.skip(!SIGNUP_OPEN, "sign-up is closed on this server");
  const email = await seedOwner("returning-link");
  await page.goto("/signup?returning=1");
  const seen = await listMessageIds(email);
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send me a code" }).click();
  await page.goto((await waitForSignInMail(email, seen)).link);
  await page.waitForURL(/\/dashboard/, { timeout: T });
});

test("an unknown address sees the same screen, gets no email and no account", async ({ page }) => {
  const email = address("nobody");
  await page.goto(`${E2E_APP_ORIGIN}/login`);
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  await page.getByRole("button", { name: "Send magic link" }).click();
  await expect(heading(page)).toBeVisible({ timeout: T });
  await enter(page, "12345678");
  await expect(page.getByText(WRONG_CODE)).toBeVisible({ timeout: T });
  expect(await listMessageIds(email)).toEqual([]);
  expect(await sql("select 1 from auth.users where email = $1", [email])).toEqual([]);
});
