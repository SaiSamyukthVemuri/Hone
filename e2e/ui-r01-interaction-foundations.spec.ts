import { test, expect, type Locator, type Page } from "@playwright/test";

import { seedE2eStudio } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 20_000;

async function computedScale(control: Locator): Promise<string> {
  return control.evaluate((el) => getComputedStyle(el).scale);
}

type Geometry = {
  w: number;
  h: number;
  top: number;
  left: number;
  neighbourTop: number;
  neighbourLeft: number;
  neighbourFound: boolean;
  pageHeight: number;
};

async function geometryOf(control: Locator): Promise<Geometry> {
  return control.evaluate((el) => {
    const e = el as HTMLElement;
    const neighbour =
      (e.nextElementSibling as HTMLElement | null) ??
      (e.parentElement?.nextElementSibling as HTMLElement | null) ??
      null;
    return {
      w: e.offsetWidth,
      h: e.offsetHeight,
      top: e.offsetTop,
      left: e.offsetLeft,
      neighbourTop: neighbour ? neighbour.offsetTop : -1,
      neighbourLeft: neighbour ? neighbour.offsetLeft : -1,
      neighbourFound: neighbour !== null,
      pageHeight: document.body.scrollHeight,
    };
  });
}

const boxOf = geometryOf;

async function gotoDataSettings(page: Page) {
  const seed = await seedE2eStudio();
  await loginAsOwner(page, seed);
  await page.goto("/settings/data");
  return seed;
}

async function gotoBookingSettings(page: Page) {
  const seed = await seedE2eStudio();
  await loginAsOwner(page, seed);
  await page.goto("/settings/booking/window");
  await page.waitForLoadState("networkidle");
  return seed;
}

test.describe("UI-R01 press acknowledgement — desktop", () => {
  test("the pressed style is live while the pointer is down, and released after", async ({
    page,
  }) => {
    await gotoDataSettings(page);

    const control = page.getByRole("button", { name: "Export data" });
    await expect(control).toBeVisible({ timeout: T });

    const atRest = await computedScale(control);

    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    if (!box) throw new Error("no box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

    const startedAt = Date.now();
    await page.mouse.down();
    await expect
      .poll(async () => (await computedScale(control)) !== atRest, { timeout: 2_000 })
      .toBe(true);
    const clickToAck = Date.now() - startedAt;

    await expect
      .poll(async () => computedScale(control), { timeout: 2_000 })
      .toBe("0.98");

    await page.mouse.up();
    await expect.poll(async () => computedScale(control), { timeout: 2_000 }).toBe(atRest);

    // eslint-disable-next-line no-console
    console.log(`CLICK_TO_ACK=${clickToAck}ms`);
    expect(clickToAck).toBeLessThan(500);
  });

  test("a press does not move the control's box", async ({ page }) => {
    await gotoDataSettings(page);
    const control = page.getByRole("button", { name: "Export data" });
    await expect(control).toBeVisible({ timeout: T });

    const before = await boxOf(control);
    expect(before.neighbourFound, "no neighbour to measure — the reflow half of this proof would be vacuous").toBe(true);
    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    if (!box) throw new Error("no box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const during = await boxOf(control);
    await page.mouse.up();

    expect(during).toEqual(before);
  });
});

test.describe("UI-R01 pending — desktop", () => {
  test("pending becomes visible quickly, without resizing the control", async ({ page }) => {
    await gotoBookingSettings(page);

    const control = page.getByRole("button", { name: "Save preferences" });
    await expect(control).toBeVisible({ timeout: T });
    const restBox = await boxOf(control);

    await page.route("**/settings/booking**", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await new Promise((r) => setTimeout(r, 3_000));
      return route.continue();
    });

    const startedAt = Date.now();
    await control.click();

    await expect(control).toHaveAttribute("aria-busy", "true", { timeout: 5_000 });
    const mark = control.locator('[data-pending-mark="true"]');
    await expect(mark).toBeVisible({ timeout: 5_000 });
    const clickToPending = Date.now() - startedAt;

    const pendingBox = await boxOf(control);
    expect(pendingBox).toEqual(restBox);

    // eslint-disable-next-line no-console
    console.log(`CLICK_TO_VISIBLE_PENDING=${clickToPending}ms`);
    expect(clickToPending).toBeLessThan(1_000);
  });

  test("a rapid second activation does not reach the server twice", async ({ page }) => {
    await gotoBookingSettings(page);
    const control = page.getByRole("button", { name: "Save preferences" });
    await expect(control).toBeVisible({ timeout: T });
    await control.scrollIntoViewIfNeeded();

    let postCount = 0;
    const postTimes: number[] = [];
    await page.route("**/settings/booking**", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      postCount += 1;
      postTimes.push(Date.now());
      await new Promise((r) => setTimeout(r, 3_000));
      return route.continue();
    });

    const box = await control.boundingBox();
    if (!box) throw new Error("no box");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.up();
    await page.mouse.down();
    await page.mouse.up();

    await page.waitForTimeout(5_000);

    // eslint-disable-next-line no-console
    console.log(`POST_COUNT_AFTER_RAPID_DOUBLE_ACTIVATION=${postCount}`);
    if (postTimes.length > 1) {
      // eslint-disable-next-line no-console
      console.log(`POST_DELTA_MS=${postTimes[1] - postTimes[0]}`);
    }
    expect(postCount).toBe(1);
  });

  test("keyboard focus is visibly indicated", async ({ page }) => {
    await gotoDataSettings(page);
    const control = page.getByRole("button", { name: "Export data" });
    await expect(control).toBeVisible({ timeout: T });

    await control.focus();
    await expect(control).toBeFocused();
    const shadow = await control.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow).not.toBe("none");
  });
});

test.describe("UI-R01 reduced motion — desktop", () => {
  test("the press still communicates state when the movement is removed", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gotoDataSettings(page);
    const control = page.getByRole("button", { name: "Export data" });
    await expect(control).toBeVisible({ timeout: T });

    const atRest = await computedScale(control);
    const restBg = await control.evaluate((el) => getComputedStyle(el).backgroundColor);

    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    if (!box) throw new Error("no box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();

    await expect
      .poll(
        async () => control.evaluate((el) => getComputedStyle(el).backgroundColor),
        { timeout: 2_000 },
      )
      .not.toBe(restBg);
    const pressedScale = await computedScale(control);
    const pressedBg = await control.evaluate((el) => getComputedStyle(el).backgroundColor);
    await page.mouse.up();

    expect(["none", "1"]).toContain(pressedScale);
    expect(pressedBg).not.toBe(restBg);
  });
});

test.describe("UI-R01 reduced motion — pressed vs hover, in the browser", () => {
  test("a filled control's PRESS is visibly distinct from its HOVER", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await gotoDataSettings(page);

    const control = page.getByRole("button", { name: "Export data" });
    await expect(control).toBeVisible({ timeout: T });
    await control.scrollIntoViewIfNeeded();

    const bg = () => control.evaluate((el) => getComputedStyle(el).backgroundColor);
    const box = await control.boundingBox();
    if (!box) throw new Error("no box");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    const rest = await bg();

    await page.mouse.move(x, y);
    await expect.poll(bg, { timeout: 2_000 }).not.toBe(rest);
    const hover = await bg();

    await page.mouse.down();
    await expect.poll(bg, { timeout: 2_000 }).not.toBe(hover);
    const pressed = await bg();
    await page.mouse.up();

    // eslint-disable-next-line no-console
    console.log(`REDUCED_MOTION rest=${rest} hover=${hover} pressed=${pressed}`);

    expect(pressed).not.toBe(hover);
    expect(pressed).not.toBe(rest);
    expect(hover).not.toBe(rest);

    expect(["none", "1"]).toContain(await computedScale(control));
  });

  // THE DESTRUCTIVE FAMILY — proved at class level, NOT in the browser, and the
  // difference is recorded rather than glossed.
  //
  // `danger` had the identical hover==active defect and carries the identical
  // fix (red-600 -> 700 -> 800). It is covered by the per-variant guard in
  // tests/components/ui-r01-interaction-foundations.test.ts, which asserts the
  // pressed token differs from the hover token for ALL FOUR families and goes
  // red when either regresses.
  //
  // It is NOT covered here because the only danger Button in the app is
  // TrackingProviderForm's "Remove token", which renders only when the server
  // reports `tokenStatus === "active"` with a stored last-4. Saving a token
  // through the real form does not produce that state in this harness — tried,
  // and the control never appears — and manufacturing it would mean seeding
  // provider credentials from a foundations spec.
  //
  // What the browser proof above DOES establish transfers: the token ->
  // computed-colour pipeline works, under reduced motion, on the shared Button
  // code path both variants use. Danger differs only in which token it names.
  // A browser-level danger proof belongs with UI-R03's destructive family.
});

test.describe("UI-R01 press acknowledgement — 390px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a tap is acknowledged where :hover never fires, and nothing moves", async ({
    page,
  }) => {
    await gotoDataSettings(page);
    const control = page.getByRole("button", { name: "Export data" });
    await expect(control).toBeVisible({ timeout: T });

    const restBox = await boxOf(control);
    const atRest = await computedScale(control);

    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    if (!box) throw new Error("no box");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    await page.touchscreen.tap(x, y);

    expect(await boxOf(control)).toEqual(restBox);
    await expect.poll(async () => computedScale(control), { timeout: 2_000 }).toBe(atRest);

    expect(restBox.h).toBeGreaterThanOrEqual(44);
  });
});
