import { test, expect, type Locator, type Page } from "@playwright/test";

import { seedE2eClient, seedE2eStudio } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 20_000;

async function computedScale(control: Locator): Promise<string> {
  return control.evaluate((el) => getComputedStyle(el).scale);
}

async function computedBg(control: Locator): Promise<string> {
  return control.evaluate((el) => getComputedStyle(el).backgroundColor);
}

async function settledBg(control: Locator): Promise<string> {
  let prev = await computedBg(control);
  for (let i = 0; i < 40; i += 1) {
    await control.page().waitForTimeout(25);
    const next = await computedBg(control);
    if (next === prev) return next;
    prev = next;
  }
  return prev;
}

async function layoutBox(control: Locator) {
  return control.evaluate((el) => {
    const e = el as HTMLElement;
    return { w: e.offsetWidth, h: e.offsetHeight };
  });
}

async function pollWhileHeld<T>(
  page: Page,
  control: Locator,
  read: () => Promise<T>,
  until: (v: T) => boolean,
  windowMs = 2_000,
): Promise<T> {
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  if (!box) throw new Error("control has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try {
    const deadline = Date.now() + windowMs;
    let last = await read();
    while (!until(last) && Date.now() < deadline) {
      await page.waitForTimeout(25);
      last = await read();
    }
    return last;
  } finally {
    await page.mouse.move(2, 2);
    await page.mouse.up();
  }
}

async function measureWhileHeld<T>(
  page: Page,
  control: Locator,
  read: () => Promise<T>,
): Promise<T> {
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  if (!box) throw new Error("control has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try {
    return await read();
  } finally {
    await page.mouse.move(2, 2);
    await page.mouse.up();
  }
}

async function gotoClientEdit(page: Page) {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/edit`);
  return { seed, clientId };
}

test.describe("UI-R02 danger press", () => {
  test("the disarmed trigger is on the touch floor and acknowledges a press", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await gotoClientEdit(page);
    const trigger = page.getByRole("button", { name: "Archive client" }).first();
    await expect(trigger).toBeVisible({ timeout: T });

    const box = await layoutBox(trigger);
    expect(box.h).toBeGreaterThanOrEqual(44);

    const restBg = await computedBg(trigger);
    expect(await computedScale(trigger)).toBe("none");

    const held = await pollWhileHeld(
      page,
      trigger,
      async () => ({
        scale: await computedScale(trigger),
        bg: await computedBg(trigger),
        reduceMatches: await trigger.evaluate(
          () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        ),
      }),
      (v) => v.scale === "0.98",
    );
    expect(
      held.scale,
      `held scale=${held.scale} reduceMatches=${held.reduceMatches}`,
    ).toBe("0.98");
    expect(held.reduceMatches, "no-preference must be in effect here").toBe(false);

    expect(held.bg).not.toBe(restBg);

    await expect(trigger).toBeVisible();
  });

  test("the SOLID danger submit paints its own third step, not a repeat of hover", async ({ page }) => {
    await gotoClientEdit(page);
    await page.getByRole("button", { name: "Archive client" }).first().click();

    const submit = page.locator('form button[type="submit"]', { hasText: "Archive client" }).first();
    await expect(submit).toBeVisible({ timeout: T });

    const box = await layoutBox(submit);
    expect(box.h).toBeGreaterThanOrEqual(44);

    const restBg = await settledBg(submit);
    await submit.hover();
    const hoverBg = await settledBg(submit);
    const heldBg = await pollWhileHeld(
      page,
      submit,
      () => computedBg(submit),
      (v) => v !== hoverBg,
    );

    expect(hoverBg).not.toBe(restBg);
    expect(heldBg).not.toBe(restBg);
    expect(heldBg).not.toBe(hoverBg);

    await expect(submit).toBeVisible();
  });

  test("with motion reduced, the danger press is still visible — colour carries it", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gotoClientEdit(page);
    await page.getByRole("button", { name: "Archive client" }).first().click();
    const submit = page.locator('form button[type="submit"]', { hasText: "Archive client" }).first();
    await expect(submit).toBeVisible({ timeout: T });

    const restBg = await computedBg(submit);
    const restScale = await computedScale(submit);

    const seen = new Set<string>();
    const held = await pollWhileHeld(
      page,
      submit,
      async () => {
        const scale = await computedScale(submit);
        seen.add(scale);
        return { scale, bg: await computedBg(submit) };
      },
      () => false,
      600,
    );
    expect([...seen].sort(), `scales seen while held: ${[...seen].join(",")}`).not.toContain("0.98");

    expect(held.scale).toBe("1");
    expect(restScale).toBe("none");

    expect(held.bg).not.toBe(restBg);
  });

  test("pressing a destructive control cannot reflow the form around it", async ({ page }) => {
    await gotoClientEdit(page);
    await page.getByRole("button", { name: "Archive client" }).first().click();
    const submit = page.locator('form button[type="submit"]', { hasText: "Archive client" }).first();
    await expect(submit).toBeVisible({ timeout: T });

    const cancel = page.getByRole("button", { name: "Cancel" }).first();
    const before = await cancel.evaluate((el) => (el as HTMLElement).offsetLeft);
    const during = await measureWhileHeld(page, submit, () =>
      cancel.evaluate((el) => (el as HTMLElement).offsetLeft),
    );
    expect(during).toBe(before);
  });
});
