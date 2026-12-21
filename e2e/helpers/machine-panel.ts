import { expect, type Page } from "@playwright/test";

// New areas load automatically. An older area without a saved identity may
// still need a click. Never wait on a trigger that disappears while loading.
export async function showMachinePanel(page: Page, timeout: number) {
  const panel = page.getByTestId("machine-first-panel");
  const opener = page.getByTestId("machine-first-open");
  await expect(async () => {
    if (!await panel.isVisible() && await opener.isVisible() && await opener.isEnabled({ timeout: 1000 })) {
      await opener.click({ timeout: 1000 });
    }
    await expect(panel).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout });
}
