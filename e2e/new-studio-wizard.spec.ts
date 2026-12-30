import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  seedE2eStudio,
  seedNoStudioAuthUser,
  seedOperatorAuthUser,
  sql,
} from "./helpers/seed";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { fillOfferUpToReview, fillStudioInformation, invitationEmails, studioBySlug, type NewStudio } from "./helpers/new-studio";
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
function newStudio(kind: string): NewStudio {
  const id = kind.toLowerCase() + "-" + randomUUID().slice(0, 8);
  return { name: "E2E " + id, slug: "e2e-" + id, ownerEmail: "success+e2e-" + id + "@harness.local" };
}
async function openWizard(page: Page): Promise<void> {
  const { email } = await seedOperatorAuthUser();
  await loginViaMagicLink(page, email);
  await page.goto(WIZARD);
  await expect(page.getByRole("heading", { name: "New studio", level: 1 })).toBeVisible();
}
const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
const STUDIO_PAGE = /\/admin\/studios\/[0-9a-f-]{36}$/;

test.describe("the operator makes an offer and the owner finishes alone", () => {
  test("complimentary: one email, the exact agreement, one acceptance, and the link stays safe", async ({ page, browser }) => {
    test.setTimeout(120_000);
    const studio = newStudio("Free");
    const mark = markResendLedger();
    await openWizard(page);
    await fillOfferUpToReview(page, studio);
    await page.getByText("See the invitation email").click();
    await expect(page.frameLocator('iframe[title="Invitation email"]').getByRole("link", { name: "Activate my studio" })).toBeVisible();
    await noSidewaysScroll(page);
    await page.getByRole("button", { name: "Create studio and send invitation" }).click();
    await page.waitForURL(STUDIO_PAGE, { timeout: 30_000 });
    await expect(page.getByText(/The owner can accept until/)).toBeVisible();

    const created = (await studioBySlug(studio.slug))!;
    expect(created).toMatchObject({ country: "CA", currency: "cad", timezone: "America/Toronto" });
    const [email, ...more] = await invitationEmails(created.id);
    expect(more).toEqual([]);
    expect(email).toMatchObject({ state: "sent", attempts: 1 });
    expect(email.subject).toMatch(/^Welcome to Hone .* your studio is ready$/);
    expect(readResendLedger(mark, { to: studio.ownerEmail })).toHaveLength(1);
    const link = email.html.match(/href="([^"]*accept-invitation[^"]*)"/)![1].replaceAll("&amp;", "&");

    const ownerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const owner = await ownerContext.newPage();
    await owner.goto(link);
    await owner.waitForURL(/\/login/, { timeout: 20_000 });
    await loginViaMagicLink(owner, studio.ownerEmail);
    await owner.waitForURL(/\/accept-invitation/, { timeout: 30_000 });
    await expect(owner.getByRole("heading", { name: "Activate " + studio.name })).toBeVisible();
    await noSidewaysScroll(owner);
    const accept = owner.getByRole("button", { name: "Accept and open my studio" });
    await expect(accept).toBeDisabled();
    await owner.getByLabel(/I accept this agreement/).check();
    await accept.click();
    await owner.waitForURL(/\/dashboard/, { timeout: 30_000 });
    await owner.goto(link);
    await owner.waitForURL(/\/dashboard/, { timeout: 30_000 });
    await ownerContext.close();

    const members = await sql<{ role: string; active: boolean }>("select role, active from public.practitioners where studio_id = $1", [created.id]);
    expect(members).toEqual([{ role: "owner", active: true }]);
    await page.reload();
    await expect(page.getByText(/Accepted by the owner/)).toBeVisible();
    await expect(page.getByText("Studio, complimentary").first()).toBeVisible();
  });

  test("free until a date: created without an email, sent later from the studio page", async ({ page }) => {
    const studio: NewStudio = { ...newStudio("Until"), country: "US", region: "NY", timezone: "America/New_York", plan: "solo", arrangement: "free_until", freeThrough: "2027-12-31" };
    await openWizard(page);
    await fillOfferUpToReview(page, studio);
    await expect(page.getByText(/December 31, 2027/).first()).toBeVisible();
    await page.getByRole("button", { name: "Create without sending" }).click();
    await page.waitForURL(STUDIO_PAGE, { timeout: 30_000 });
    await expect(page.getByText(/The owner has not been invited yet/)).toBeVisible();
    const created = (await studioBySlug(studio.slug))!;
    expect(created).toMatchObject({ country: "US", currency: "usd" });
    expect(await invitationEmails(created.id)).toEqual([]);
    await page.getByRole("button", { name: "Send invitation" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("The invitation was sent.")).toBeVisible({ timeout: 20_000 });
    expect(await invitationEmails(created.id)).toHaveLength(1);
  });

  test("a draft makes no studio and no email, and opens again where it was", async ({ page }) => {
    const studio = newStudio("Draft");
    const mark = markResendLedger();
    await openWizard(page);
    await fillStudioInformation(page, studio);
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(page.getByText(/no email was sent/)).toBeVisible();
    expect(await studioBySlug(studio.slug)).toBeNull();
    expect(readResendLedger(mark, { to: studio.ownerEmail })).toEqual([]);
    await page.goto("/admin/onboarding");
    await page.getByRole("link", { name: studio.name }).click();
    await expect(page.locator("#ownerEmail")).toHaveValue(studio.ownerEmail);
    await expect(page.locator("#timezone")).toHaveValue("America/Toronto");
  });

  test("a reserved booking link is refused beside its field", async ({ page }) => {
    await openWizard(page);
    await fillStudioInformation(page, { ...newStudio("Reserved"), slug: "admin" });
    await page.getByRole("button", { name: "Continue to plan" }).click();
    await expect(page.locator("#slug-error")).toContainText(/reserved/i);
    await expect(page.getByRole("heading", { name: "Studio information", level: 2 })).toBeVisible();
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
      page.getByRole("heading", { name: "Overview", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /Needs attention/, level: 2 }),
    ).toBeVisible();
    await expect(page.getByText(/Could not read/)).toHaveCount(0);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    for (const [path, heading] of [["studios", "Studios"], ["subscriptions", "Subscriptions"], ["leads", "Leads"], ["ops-alerts", "Operations"]] as const) {
      await page.goto("/admin/" + path);
      await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
      await expect(page.getByText(/could not be read|Could not read/)).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), path).toBeLessThanOrEqual(1);
    }
    await expect(page.getByText(/Stripe runtime:/)).toBeVisible();
    await expect(page.getByText(/test mode: no real charges/)).toBeVisible();
    await page
      .getByRole("link", { name: "New studio", exact: true })
      .first()
      .click();
    await page.waitForURL(/\/admin\/studios\/new/, { timeout: 20_000 });
    await expect(
      page.getByRole("heading", { name: "New studio", level: 1 }),
    ).toBeVisible();
  });
});
test.describe("Admin studio detail privacy (PR #256)", () => {
  test("operator finds a studio in the directory, sees the last sign-in and can open the redacted studio detail", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const lastSignIn = "2026-03-01T14:23:00Z";
    await sql("update auth.users set last_sign_in_at = $1 where email = $2", [
      lastSignIn, seed.ownerEmail,
    ]);
    const { email: operatorEmail } = await seedOperatorAuthUser();
    await loginViaMagicLink(page, operatorEmail);
    await page.goto("/admin/studios");
    const search = page.getByRole("searchbox", { name: "Find a studio, owner or email", exact: true });
    await expect(search).toBeVisible();
    await search.fill(seed.ownerEmail);
    await page.getByRole("button", { name: "Search" }).click();
    const studioLink = page.getByRole("link", { name: seed.studioName, exact: true });
    const row = page.getByRole("row").filter({ has: studioLink });
    await expect(page.getByRole("main").getByRole("row")).toHaveCount(2);
    const expected = await page.evaluate((iso) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }), lastSignIn);
    await expect(row).toContainText("Signed in " + expected);
    await expect(row).toContainText("Active");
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
