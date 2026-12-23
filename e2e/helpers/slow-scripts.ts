import { expect, type Locator, type Page } from "@playwright/test";

/** A slow phone: the page is drawn, its scripts wait until the returned function is called. */
export async function holdScripts(page: Page): Promise<() => Promise<void>> {
  const scripts = "**/_next/static/**/*.js";
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route(scripts, async (route) => {
    await released;
    await route.continue();
  });
  return async () => {
    release();
    await page.unroute(scripts);
  };
}

/** True once the page's scripts have taken over this field. */
export const started = (field: Locator) =>
  field.evaluate((el) => Object.keys(el).some((key) => key.startsWith("__reactProps$")));

export async function expectNotStarted(field: Locator): Promise<void> {
  await expect(field).toBeVisible();
  expect(await started(field), "the choice below is made before the scripts run").toBe(false);
}
