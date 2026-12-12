import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  seedE2eStudio,
  seedNoStudioAuthUser,
  seedOperatorAuthUser,
  getWelcomeEmailStatusBySlug,
  sql,
} from "./helpers/seed";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
const WIZARD = "/admin/studios/new";
async function loginViaMagicLink(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(email);
  const seen = await listMessageIds(email);
  await page.getByRole("button", { name: /send magic link/i }).click();
  const link = await waitForMagicLink(email, E2E_APP_ORIGIN, {
    excludeIds: seen,
  });
  await page.goto(link);
}
test.describe("New Studio Wizard access control", () => {
  test("anonymous users hitting the wizard are redirected to /login", async ({
    page,
  }) => {
    await page.goto(WIZARD);
    await page.waitForURL(/\/login/, { timeout: 20_000 });
  });
  test("a signed-in no-studio NON-operator is gated to /no-access", async ({
    page,
  }) => {
    const { email } = await seedNoStudioAuthUser();
    await loginViaMagicLink(page, email);
    await page.goto(WIZARD);
    await page.waitForURL(/\/no-access/, { timeout: 20_000 });
    await expect(
      page.getByRole("heading", { name: "No studio access yet" }),
    ).toBeVisible();
  });
});
test.describe("operator creates a studio + owner invitation", () => {
  test("operator creates a US studio and confirms USD before Stripe setup", async ({
    page,
  }) => {
    const { email: operatorEmail } = await seedOperatorAuthUser();
    await loginViaMagicLink(page, operatorEmail);
    await page.goto(WIZARD);
    await expect(
      page.getByRole("heading", { name: "New studio", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByText("Create a studio and owner invitation. Internal setup only."),
    ).toBeVisible();
    const runId = randomUUID().slice(0, 8);
    const slug = `e2e-wizard-${runId}`;
    const ownerEmail = `success+e2e-wizard-owner-${runId}@harness.local`;
    await page.locator("#name").fill(`E2E Wizard Studio ${runId}`);
    await page.locator("#slug").fill(slug);
    await page.locator("#owner_display_name").fill(`E2E Wizard Owner ${runId}`);
    await page.locator("#owner_email").fill(ownerEmail);
    await expect(page.locator("#timezone")).toHaveValue("");
    await page.locator("#timezone").selectOption("Pacific/Auckland");
    await page.getByLabel("Payment country and currency").selectOption("US");
    await page.getByLabel("Billing arrangement").selectOption("pilot_agreement");
    await page.getByLabel("Plan", { exact: true }).selectOption("solo");
    await page
      .getByRole("button", { name: /create studio & owner invitation/i })
      .click();
    await expect(
      page.getByRole("heading", { name: "Studio created", level: 1 }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(
      page.getByRole("link", { name: `/book/${slug}` }).first(),
    ).toBeVisible();
    await expect(page.getByText(ownerEmail)).toBeVisible();
    await expect(page.getByText("US · USD")).toBeVisible();
    await expect(page.getByText("Pacific/Auckland", { exact: true })).toBeVisible();
    const [jurisdiction] = await sql<{ payment_country: string; payment_currency: string }>(
      `select j.payment_country, j.payment_currency
         from public.studio_payment_jurisdictions j
         join public.studios s on s.id = j.studio_id
        where s.slug = $1`,
      [slug],
    );
    expect(jurisdiction).toEqual({ payment_country: "US", payment_currency: "usd" });
    await expect(page.getByText(/owner · pending/i)).toBeVisible();
    await expect(
      page.getByText(/Payments are not connected until the studio completes Stripe/),
    ).toBeVisible();
  });
  test("with guided onboarding enabled, the welcome email is sent (fake Resend success)", async ({
    page,
  }) => {
    test.skip(
      process.env.HONE_E2E_FAKE_RESEND !== "1",
      "requires HONE_E2E_FAKE_RESEND=1",
    );
    const { email: operatorEmail } = await seedOperatorAuthUser();
    await loginViaMagicLink(page, operatorEmail);
    await page.goto(WIZARD);
    const runId = randomUUID().slice(0, 8);
    const slug = `e2e-welcome-${runId}`;
    const ownerEmail = `success+e2e-welcome-owner-${runId}@harness.local`;
    await page.locator("#name").fill(`E2E Welcome Studio ${runId}`);
    await page.locator("#slug").fill(slug);
    await page.locator("#owner_display_name").fill(`E2E Welcome Owner ${runId}`);
    await page.locator("#owner_email").fill(ownerEmail);
    await page.locator("#timezone").selectOption("America/Toronto");
    await page.getByLabel("Payment country and currency").selectOption("CA");
    await page.getByLabel("Billing arrangement").selectOption("complimentary");
    await page.getByLabel("Plan", { exact: true }).selectOption("studio");
    await page.locator('input[name="enable_onboarding_v2"]').check();
    await page
      .getByRole("button", { name: /create studio & owner invitation/i })
      .click();
    await expect(
      page.getByRole("heading", { name: "Studio created", level: 1 }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("CA · CAD", { exact: true })).toBeVisible();
    await expect
      .poll(() => getWelcomeEmailStatusBySlug(slug), { timeout: 10_000 })
      .toBe("sent");
  });
  test("refuses to create a studio until a timezone is chosen (no default zone)", async ({
    page,
  }) => {
    const { email: operatorEmail } = await seedOperatorAuthUser();
    await loginViaMagicLink(page, operatorEmail);
    await page.goto(WIZARD);
    const runId = randomUUID().slice(0, 8);
    const slug = `e2e-no-tz-${runId}`;
    await page.locator("#name").fill(`No Timezone ${runId}`);
    await page.locator("#slug").fill(slug);
    await page.locator("#owner_display_name").fill("T Owner");
    await page.locator("#owner_email").fill(`no-tz-${runId}@harness.local`);
    await page.getByLabel("Payment country and currency").selectOption("US");
    await page.getByLabel("Billing arrangement").selectOption("pilot_agreement");
    await page.getByLabel("Plan", { exact: true }).selectOption("solo");
    await expect(page.locator("#timezone")).toHaveValue("");
    await page.locator("#timezone").evaluate((el: HTMLSelectElement) => el.removeAttribute("required"));
    await page
      .getByRole("button", { name: /create studio & owner invitation/i })
      .click();
    await expect(page.getByText("Choose the studio timezone.")).toBeVisible({
      timeout: 20_000,
    });
    const created = await sql<{ id: string }>(
      `select id from public.studios where slug = $1`,
      [slug],
    );
    expect(created).toHaveLength(0);
  });
  test("rejects a reserved / malformed slug with an inline error (no studio created)", async ({
    page,
  }) => {
    const { email: operatorEmail } = await seedOperatorAuthUser();
    await loginViaMagicLink(page, operatorEmail);
    await page.goto(WIZARD);
    const runId = randomUUID().slice(0, 8);
    await page.locator("#name").fill(`Reserved Test ${runId}`);
    await page.locator("#slug").evaluate((el: HTMLInputElement) => {
      el.removeAttribute("pattern");
      el.removeAttribute("required");
    });
    await page.locator("#slug").fill("admin");
    await page.locator("#owner_display_name").fill("R Owner");
    await page.locator("#owner_email").fill(`reserved-${runId}@harness.local`);
    await page.locator("#timezone").selectOption("Europe/London");
    await page.getByLabel("Payment country and currency").selectOption("US");
    await page.getByLabel("Billing arrangement").selectOption("pilot_agreement");
    await page.getByLabel("Plan", { exact: true }).selectOption("solo");
    await page
      .getByRole("button", { name: /create studio & owner invitation/i })
      .click();
    await expect(page.getByText(/is reserved/i)).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByRole("heading", { name: "New studio", level: 1 }),
    ).toBeVisible();
  });
});
test.describe("Admin Console V1 (PR #255)", () => {
  test("operator sees the console and reaches the wizard from it (no overflow)", async ({
    page,
  }) => {
    const { email: operatorEmail } = await seedOperatorAuthUser();
    await loginViaMagicLink(page, operatorEmail);
    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: "Admin", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByText("Internal operator tools for invite-only studio setup."),
    ).toBeVisible();
    await expect(page.getByText(/Stripe runtime:/)).toBeVisible();
    await expect(
      page.getByText(/test mode: no real charges/),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Studios", level: 2 }),
    ).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await page
      .getByRole("link", { name: "Create new studio" })
      .first()
      .click();
    await page.waitForURL(/\/admin\/studios\/new/, { timeout: 20_000 });
    await expect(
      page.getByRole("heading", { name: "New studio", level: 1 }),
    ).toBeVisible();
  });
});
test.describe("Admin studio detail privacy (PR #256)", () => {
  test("operator sees the last sign-in beside Created and can open the redacted studio detail", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const lastSignIn = "2026-03-01T14:23:00Z";
    await sql("update auth.users set last_sign_in_at = $1 where email = $2", [
      lastSignIn, seed.ownerEmail,
    ]);
    const { email: operatorEmail } = await seedOperatorAuthUser();
    await loginViaMagicLink(page, operatorEmail);
    await page.goto("/admin");
    const studioLink = page.getByRole("link", { name: seed.studioName, exact: true });
    const studioTable = page.getByRole("table").filter({ has: studioLink });
    const signInHeader = studioTable.locator('th:has-text("Created") + th');
    await expect(signInHeader).toContainText("Last sign-in");
    const index = await signInHeader.evaluate((cell: HTMLTableCellElement) => cell.cellIndex);
    const row = studioTable.getByRole("row").filter({ has: studioLink });
    const expected = await page.evaluate((iso) => new Date(iso).toLocaleString([], {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
    }), lastSignIn);
    await expect(row.getByRole("cell").nth(index)).toHaveText(expected);
    await studioLink.click();
    await expect(
      page.getByRole("heading", { name: seed.studioName, level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Counts", level: 2 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Setup checks", level: 2 }),
    ).toBeVisible();
    await expect(page.getByText(/account ids are redacted/)).toBeVisible();
    await expect(
      page.getByText(/No test-mode row, not connected in this mode\./),
    ).toBeVisible();
    await expect(page.getByText(seed.clientName)).toHaveCount(0);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
