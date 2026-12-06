import { expect, type Locator } from "@playwright/test";

export async function ensureLastVisitDetailsOpen(toggle: Locator, timeout = 15_000): Promise<void> {
  await expect(toggle).toBeVisible({ timeout });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout });
}

export async function closeLastVisitDetails(toggle: Locator, timeout = 15_000): Promise<void> {
  await expect(toggle).toBeVisible({ timeout });
  if ((await toggle.getAttribute("aria-expanded")) === "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false", { timeout });
}
