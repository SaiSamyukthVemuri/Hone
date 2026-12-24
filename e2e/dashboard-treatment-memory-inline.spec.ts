import { test, expect, type Page } from "@playwright/test";
import { seedE2eStudio, seedE2eDashboardMemoryClient } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { ensureLastVisitDetailsOpen, closeLastVisitDetails } from "./helpers/last-visit-details";
import { openVisit } from "./helpers/today-row";
const T = 20_000;
const SETTLE_MS = 3_500;
function dashboardPath(page: Page): string {
  return new URL(page.url()).pathname;
}
test.describe("D1 — the Treatment Memory disclosure stays on the Dashboard", () => {
  test("expanding, waiting and collapsing never leaves /dashboard", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const priorNote = "Client reported sensitivity after the prior visit.";
    const { appointmentId } = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: priorNote,
      nextVisitNote: "E2E plan: re-check tolerance on the first pass.",
    });
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { name: "Today", exact: true }),
    ).toBeVisible({ timeout: T });
    const urlBefore = page.url();
    expect(dashboardPath(page)).toBe("/dashboard");
    await openVisit(page.locator(`#appointment-${appointmentId}`));
    const toggle = page.getByTestId("dashboard-memory-toggle").first();
    await expect(toggle).toBeVisible({ timeout: T });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("dashboard-memory-full")).toHaveCount(0);
    await ensureLastVisitDetailsOpen(toggle);
    const full = page.getByTestId("dashboard-memory-full").first();
    await expect(full).toBeVisible({ timeout: T });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const card = full.getByTestId("appointment-prep-memory");
    await expect(card).toBeVisible();
    await expect(full.getByText("Last treatment", { exact: true })).toBeVisible();
    await expect(card.getByTestId("prep-areas")).toContainText("Upper lip");
    await expect(card.getByTestId("prep-setup-area").first()).toContainText(
      "27.12 MHz",
    );
    await expect(card.getByTestId("prep-setup-area").first().getByTestId("prep-note-item")).toContainText(priorNote);
    await page.waitForTimeout(SETTLE_MS);
    expect(page.url(), "expanding must not navigate").toBe(urlBefore);
    expect(dashboardPath(page)).toBe("/dashboard");
    await expect(full).toBeVisible();
    await expect(card.getByTestId("prep-areas")).toContainText("Upper lip");
    await expect(
      card.getByTestId("prep-full-chart-link"),
      "the embedded card must not carry an Open-full-chart CTA",
    ).toHaveCount(0);
    await expect(full.getByText("Open full chart")).toHaveCount(0);
    await closeLastVisitDetails(toggle);
    await expect(page.getByTestId("dashboard-memory-full")).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await page.waitForTimeout(SETTLE_MS);
    expect(page.url(), "collapsing must not navigate either").toBe(urlBefore);
    expect(dashboardPath(page)).toBe("/dashboard");
    await page
      .locator(`a[href="/calendar/${appointmentId}"]`)
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/calendar/${appointmentId}$`), {
      timeout: T,
    });
  });
  test("save a lasting pin from the roster without opening the client or the prior chart", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { appointmentId } = await seedE2eDashboardMemoryClient(seed, { cautionNote: null });
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");
    const row = page.locator(`#appointment-${appointmentId}`);
    const message = "Away in Ecuador February 1–28.";
    await openVisit(row);
    await row.getByRole("button", { name: /^Add pinned note for / }).click();
    const input = row.getByRole("textbox", { name: /^Pinned note for / });
    await expect(input).toBeFocused();
    await input.fill(message);
    await input.press("Enter");
    await expect(input).toBeHidden({ timeout: T });
    await expect(row.getByText(message, { exact: true })).toBeVisible({ timeout: T });
    expect(dashboardPath(page)).toBe("/dashboard");
    await page.reload();
    await expect(row.getByText(message, { exact: true })).toBeVisible({ timeout: T });
    await expect(row.getByTestId("dashboard-memory-toggle")).toHaveAttribute("aria-expanded", "false");
  });
  test("the STANDALONE appointment-prep card keeps its full-chart navigation", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { appointmentId } = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
    });
    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${appointmentId}`);
    const card = page.getByTestId("appointment-prep-memory");
    await expect(card).toBeVisible({ timeout: T });
    const link = card.getByTestId("prep-full-chart-link");
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", /\/clients\/.+\/sessions\/.+/);
    await link.click();
    await expect(page).toHaveURL(/\/clients\/[^/]+\/sessions\/[^/]+$/, {
      timeout: T,
    });
  });
});
test.describe("D2/D3/D4 — finished setup and pilot tooling are off the Dashboard", () => {
  test("no completed-setup cards and no Pilot learning card render", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await seedE2eDashboardMemoryClient(seed, { cautionNote: null });
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { name: "Today", exact: true }),
    ).toBeVisible({ timeout: T });
    await test.step("D2: booking readiness is COMPLETE, so no booking card at all", async () => {
      await expect(
        page.getByRole("heading", { name: "Booking page ready" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Set up your booking page" }),
      ).toHaveCount(0);
      await expect(page.getByText("Your public booking page is live")).toHaveCount(0);
    });
    await test.step("D2 control: the booking link still lives on its settings page", async () => {
      await page.goto("/settings/booking");
      const linkInput = page.locator(`input[readonly][value$="/book/${seed.slug}"]`);
      await expect(linkInput).toBeVisible({ timeout: T });
      await expect(linkInput).toHaveValue(new RegExp(`/book/${seed.slug}$`));
      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { name: "Today", exact: true }),
      ).toBeVisible({ timeout: T });
    });
    await test.step("D3: no 'Setup complete' congratulation anywhere", async () => {
      await expect(page.getByText("Setup complete.")).toHaveCount(0);
      await expect(page.getByText("Getting started checklist")).toHaveCount(0);
    });
    await test.step("D3 control: an INCOMPLETE studio still gets its assistance", async () => {
      await expect(
        page.getByRole("link", { name: /Getting started/ }),
      ).toBeVisible({ timeout: T });
    });
    await test.step("D3 control: the dedicated route is still reachable", async () => {
      await page.goto("/getting-started");
      await expect(
        page.getByRole("heading", { name: /Getting started/i }).first(),
      ).toBeVisible({ timeout: T });
      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { name: "Today", exact: true }),
      ).toBeVisible({ timeout: T });
    });
    await test.step("D4: Pilot learning is gone, copy and all", async () => {
      await expect(
        page.getByRole("heading", { name: "Pilot learning" }),
      ).toHaveCount(0);
      await expect(page.getByText("Send it to Sam")).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Know another electrologist?" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Send feedback" }),
      ).toHaveCount(0);
    });
    await test.step("D4: the quiet feedback footers are gone TOO", async () => {
      await expect(page.getByText("Was this useful?")).toHaveCount(0);
      await expect(
        page.locator('a[href^="mailto:hello@hone.care"]'),
      ).toHaveCount(0);
    });
    await test.step("D4 control: the SHARED helper was not over-deleted", async () => {
      const res = await page.request.get("/getting-started");
      expect(res.status()).toBeLessThan(400);
    });
    await test.step("regression: the operational hierarchy is unchanged", async () => {
      const headings = await page
        .locator("main h2, h2")
        .allTextContents();
      const own = headings.filter((h) =>
        ["Today", "Needs attention", "Birthdays this month"].includes(h.trim()),
      );
      expect(own[0]).toBe("Today");
      expect(own[1]).toBe("Needs attention");
      await expect(
        page.getByRole("heading", { name: "Needs attention", exact: true }),
      ).toBeVisible();
    });
  });
});
