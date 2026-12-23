import { expect, type Locator, type Page } from "@playwright/test";

export const visitRows = (page: Page): Locator => page.locator('[id^="appointment-"]');

// A visit on the dashboard always shows its safety lines, its status and the step that is due. Its "Details" button opens everything
// else: the last treatment, the note for today, the card status and the other links.
export async function openVisit(row: Locator, timeout = 20_000): Promise<void> {
  await showVisit(row, timeout);
  await setVisit(row, "true", timeout);
}

export async function closeVisit(row: Locator, timeout = 20_000): Promise<void> {
  await showVisit(row, timeout);
  await setVisit(row, "false", timeout);
}

export async function openEveryVisit(rows: Locator, timeout = 20_000): Promise<void> {
  await expect(rows.first()).toBeVisible({ timeout });
  for (const row of await rows.all()) await openVisit(row, timeout);
}

// A visit of today with nothing left to do (paid, charted, or a no-show) stands behind one line under the others. It is not on the page
// until that line is pressed.
export async function showFinishedVisits(page: Page, timeout = 20_000): Promise<void> {
  await pressLine(page.getByTestId("today-finished"), timeout);
}

async function pressLine(line: Locator, timeout: number): Promise<void> {
  if (!(await line.isVisible())) return;
  await expect(async () => {
    if ((await line.getAttribute("aria-expanded")) === "false") await line.click();
    await expect(line).toHaveAttribute("aria-expanded", "true", { timeout: 1_000 });
  }).toPass({ timeout });
}

// With more than two visits that wait for checkout, the older ones stand behind a line of their own.
export async function showVisit(row: Locator, timeout = 20_000): Promise<void> {
  await expect(async () => {
    for (const line of ["today-waiting", "today-finished"]) if (!(await row.isVisible())) await pressLine(row.page().getByTestId(line), timeout);
    await expect(row).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout });
}

// A click that lands before the page is ready for it is lost, so read the button again until it says what was asked for.
async function setVisit(row: Locator, open: "true" | "false", timeout: number): Promise<void> {
  const toggle = row.getByTestId("today-row-toggle");
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== open) await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", open, { timeout: 1_000 });
  }).toPass({ timeout });
  await row.evaluate(async (visit) => {
    const moving = visit.getAnimations({ subtree: true }).filter((motion) => motion.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.allSettled(moving.map((motion) => motion.finished));
  });
}
