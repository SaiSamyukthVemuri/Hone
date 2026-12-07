import { expect, test, type Page } from "@playwright/test";
import {
  seedConfirmedAppointment,
  seedE2eClient,
  seedE2eIntake,
  seedE2eMember,
  seedE2eStudio,
  sql,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
const DECLARE_NOTHING = (() => {}) as unknown as typeof test;
const SHOTS = process.env.HON44_SCREENSHOT_DIR;
const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 800 }, touch: false },
  { name: "ipad-portrait", viewport: { width: 820, height: 1180 }, touch: true },
] as const;
const OWNER_SECTIONS = [
  "Booking & availability",
  "Messages",
  "Payments & fees",
  "Client forms & care",
  "Studio & team",
  "Services & machines",
  "Connections & data",
];
const RESTRICTED_SETTINGS = [
  "/settings/forms",
  "/settings/forms/intake-preview",
  "/settings/intake",
  "/settings/forms/postcare",
  "/settings/forms/cancellation-policy",
  "/settings/consent",
  "/settings/studio/client-portal",
  "/settings/studio/email",
  "/settings/studio/text-messages",
  "/settings/team",
  "/settings/studio/details",
  "/settings/payments/setup",
  "/settings/payments/fees",
];
const RESTRICTED_BUSINESS = [
  "/financials/analytics",
  "/financials/statement",
  "/financials/statements",
  "/dashboard/capacity",
];
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}
async function settingsCategories(page: Page, touch: boolean): Promise<string[]> {
  await page.goto("/settings");
  if (touch) {
    await page.getByRole("button", { name: "Settings menu" }).click();
    const nav = page.getByRole("dialog", { name: "Settings menu" }).getByRole("navigation", { name: "Settings categories" });
    await expect(nav).toBeVisible();
    const names = await nav.getByRole("link").allInnerTexts();
    await page.getByRole("dialog", { name: "Settings menu" }).getByRole("button", { name: "Close" }).click();
    return names.map((n) => n.trim());
  }
  const nav = page.getByRole("complementary", { name: "Settings navigation" }).getByRole("navigation", { name: "Settings categories" });
  await expect(nav).toBeVisible();
  return (await nav.getByRole("link").allInnerTexts()).map((n) => n.trim());
}
async function businessNavCount(page: Page, touch: boolean): Promise<number> {
  await page.goto("/dashboard");
  if (!touch) {
    await expect(page.getByTestId("nav-dashboard")).toBeVisible();
    return page.getByTestId("nav-business").count();
  }
  await page.getByRole("button", { name: "Open navigation menu" }).click();
  const menu = page.getByRole("navigation", { name: "Mobile navigation" });
  await expect(menu).toBeVisible();
  const count = await menu.getByTestId("mobile-nav-business-heading").count();
  await page.keyboard.press("Escape");
  return count;
}
async function intakeCount(clientId: string): Promise<number> {
  const rows = await sql<{ n: number }>(
    "select count(*)::int as n from public.client_intake_forms where client_id = $1",
    [clientId],
  );
  return rows[0]!.n;
}
for (const { name, viewport, touch } of VIEWPORTS) {
  test.describe(`practitioner settings boundary (${name})`, () => {
    test.use({ viewport, hasTouch: touch, isMobile: touch });
    const narrowOnly: typeof test = name === "ipad-portrait" ? test : DECLARE_NOTHING;
    let seed: E2eSeed;
    let member: { email: string; practitionerId: string };
    test.beforeEach(async () => {
      seed = await seedE2eStudio();
      member = await seedE2eMember(seed);
    });
    test("the practitioner's navigation lacks every owner-managed section", async ({ page }) => {
      await loginByMagicLink(page, member.email);
      const categories = await settingsCategories(page, touch);
      expect(categories).toContain("My profile");
      for (const section of OWNER_SECTIONS) expect(categories, section).not.toContain(section);
      await shot(page, `${name}-practitioner-settings`);
      expect(await businessNavCount(page, touch)).toBe(0);
    });
    narrowOnly("each restricted URL is refused in place for the practitioner", async ({ page }) => {
      await loginByMagicLink(page, member.email);
      for (const url of RESTRICTED_SETTINGS) {
        await page.goto(url);
        await expect(page, url).toHaveURL(new RegExp(`${url.replace(/\//g, "\\/")}$`));
        await expect(page.getByTestId("owner-only-denied"), url).toBeVisible();
        await expect(page.getByRole("heading", { name: "This page is for the studio owner" }), url).toBeVisible();
      }
      await page.goto("/settings/forms/intake-preview");
      await shot(page, `${name}-practitioner-intake-preview-refused`);
      for (const url of RESTRICTED_BUSINESS) {
        await page.goto(url);
        await expect(page, url).toHaveURL(new RegExp(`${url.replace(/\//g, "\\/")}$`));
        await expect(page.getByText(/Only (the )?studio owners? can see/), url).toBeVisible();
      }
    });
    narrowOnly("the practitioner reviews a submitted intake and consent from an assigned visit", async ({ page }) => {
      const { clientId } = await seedE2eClient(seed);
      const intakeId = await seedE2eIntake(seed.studioId, clientId, "submitted");
      const start = new Date(Date.now() + 24 * 3600_000);
      start.setUTCHours(15, 0, 0, 0);
      const apptId = await seedConfirmedAppointment(
        seed.studioId, member.practitionerId, clientId,
        start.toISOString(), new Date(start.getTime() + 3600_000).toISOString(),
      );
      await loginByMagicLink(page, member.email);
      await page.goto(`/calendar/${apptId}`);
      await page.getByRole("link", { name: "Review intake" }).click();
      await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/intake`));
      await expect(page.getByRole("heading", { name: "Health intake" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Consent forms" })).toBeVisible();
      await shot(page, `${name}-practitioner-intake-review`);
      await page.getByTestId("intake-mark-reviewed").click();
      await page
        .getByRole("alertdialog", { name: "Mark this intake reviewed?" })
        .getByRole("button", { name: "Mark reviewed" })
        .click();
      await expect.poll(async () => {
        const rows = await sql<{ status: string; reviewed_by: string | null }>(
          "select status, reviewed_by from public.client_intake_forms where id = $1",
          [intakeId],
        );
        return rows[0];
      }).toEqual({ status: "reviewed", reviewed_by: member.practitionerId });
    });
    narrowOnly("the practitioner requests a missing intake from an assigned visit", async ({ page }) => {
      const { clientId } = await seedE2eClient(seed);
      await seedE2eIntake(seed.studioId, clientId, "in_progress");
      const start = new Date(Date.now() + 24 * 3600_000);
      start.setUTCHours(16, 0, 0, 0);
      const apptId = await seedConfirmedAppointment(
        seed.studioId, member.practitionerId, clientId,
        start.toISOString(), new Date(start.getTime() + 3600_000).toISOString(),
      );
      const before = await intakeCount(clientId);
      await loginByMagicLink(page, member.email);
      await page.goto(`/calendar/${apptId}`);
      await expect(page.getByText("Intake: started, not yet submitted.")).toBeVisible();
      await page.getByRole("link", { name: "Health & Forms" }).click();
      await page.getByRole("link", { name: "View intake" }).click();
      await expect(page).toHaveURL(new RegExp(`/clients/${clientId}/intake`));
      await page.getByRole("button", { name: "Send a new intake form" }).click();
      const email = page.getByRole("checkbox", { name: /Email the client the new intake link/ });
      if (await email.isChecked()) await email.uncheck();
      await page.getByRole("button", { name: "Create new intake request" }).click();
      await expect.poll(() => intakeCount(clientId)).toBe(before + 1);
      await shot(page, `${name}-practitioner-intake-requested`);
    });
    test("the owner still sees every section and page", async ({ page }) => {
      await loginAsOwner(page, seed);
      const categories = await settingsCategories(page, touch);
      for (const section of [...OWNER_SECTIONS, "My profile"]) expect(categories, section).toContain(section);
      await shot(page, `${name}-owner-settings`);
      expect(await businessNavCount(page, touch)).toBe(1);
      for (const url of ["/settings/forms/intake-preview", "/settings/forms/postcare", "/settings/consent", "/settings/team", "/settings/studio/email"]) {
        await page.goto(url);
        await expect(page.getByTestId("owner-only-denied"), url).toHaveCount(0);
        await expect(page.locator("[data-settings-heading]").first(), url).toBeVisible();
      }
      await page.goto("/settings/forms");
      await expect(page).toHaveURL(/\/settings\/forms\/postcare$/);
    });
  });
}
