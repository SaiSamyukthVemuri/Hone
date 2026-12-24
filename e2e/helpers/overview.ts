import { expect, type Page } from "@playwright/test";

// The dashboard opens calm: the figures, the practice snapshot and the birthdays wait behind "Show overview". The choice is kept per
// person, so later visits to the dashboard in the same browser context find it open.
export async function showOverview(page: Page, timeout = 20_000): Promise<void> {
  const toggle = page.getByTestId("overview-toggle");
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout });
  await expect(page.getByTestId("dashboard-tiles")).toBeVisible({ timeout });
  // The cards come with the answer to the press. Their places are there before it.
  await expect(page.locator('[data-testid="dashboard-tiles"] [data-testid^="tile-"]').first()).toBeVisible({ timeout });
}

// Needs attention shows the few clients that matter most. The others, the notes about the list and the dismissed reminders wait behind
// one button, and every page load closes it again.
export async function showAllAttention(page: Page, timeout = 20_000): Promise<void> {
  const toggle = page.getByTestId("needs-attention-toggle");
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout });
}
