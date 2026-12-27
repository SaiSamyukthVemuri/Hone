import { expect, type Locator, type Page } from "@playwright/test";

export const visitRows = (page: Page): Locator => page.locator('[id^="appointment-"]');

// A visit on the dashboard always shows its safety lines, its status and the step that is due. Its "Details" button opens everything
// else: the last treatment, the note for this visit, the card status and the other links.
export async function openVisit(row: Locator, timeout = 20_000): Promise<void> {
  await setVisit(row, "true", timeout);
}

export async function closeVisit(row: Locator, timeout = 20_000): Promise<void> {
  await setVisit(row, "false", timeout);
}

export async function openEveryVisit(rows: Locator, timeout = 20_000): Promise<void> {
  await expect(rows.first()).toBeVisible({ timeout });
  for (const row of await rows.all()) await openVisit(row, timeout);
}

// A click that lands before the page is ready for it is lost, so read the button again until it says what was asked for.
async function setVisit(row: Locator, open: "true" | "false", timeout: number): Promise<void> {
  const toggle = row.getByTestId("today-row-toggle");
  await expect(async () => {
    if ((await toggle.getAttribute("aria-expanded")) !== open) await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", open, { timeout: 1_000 });
  }).toPass({ timeout });
  // The browser stops the clock of an animation inside a closed part, so waiting for one there would never end.
  await row.evaluate(async (visit) => {
    const moving = visit.getAnimations({ subtree: true }).filter((motion) => {
      const effect = motion.effect as KeyframeEffect | null;
      return effect?.getComputedTiming().iterations !== Infinity && effect?.target?.checkVisibility();
    });
    await Promise.allSettled(moving.map((motion) => motion.finished));
  });
}
