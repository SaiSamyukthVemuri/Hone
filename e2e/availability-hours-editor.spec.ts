import { test, expect, type Locator, type Page, type Route } from "@playwright/test";
import { seedE2eStudio, getStudioWeeklyDefaults, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { E2E_APP_ORIGIN } from "./helpers/local-env";
import { listMessageIds, waitForMagicLink } from "./helpers/mail";

let seed: E2eSeed;

type Row = Awaited<ReturnType<typeof getStudioWeeklyDefaults>>[number];

function hours(rows: Row[]): Record<number, string> {
  const out: Record<number, string> = {};
  for (const r of rows) {
    if (r.practitioner_id !== null) continue;
    out[r.day_of_week] = r.is_open
      ? `${String(r.open_time).slice(0, 5)}-${String(r.close_time).slice(0, 5)}`
      : "closed";
  }
  return out;
}

async function openDay(page: Page, day: string) {
  await page.getByRole("button", { name: `Edit ${day}` }).click();
  await expect(page.getByLabel(`${day} opens`)).toBeVisible();
}

test.beforeAll(async () => {
  expect(E2E_APP_ORIGIN).toMatch(/^https?:\/\/(localhost|127\.0\.0\.1)/);
  seed = await seedE2eStudio();
});

const APP_ORIGIN = new URL(E2E_APP_ORIGIN).origin;

async function withoutHttpsUpgrade(route: Route) {
  const request = route.request();
  if (request.resourceType() !== "document" || request.method() !== "GET") return route.fallback();
  const url = new URL(request.url());
  if (url.origin !== APP_ORIGIN || url.pathname.startsWith("/auth/")) return route.fallback();
  const response = await route.fetch({ maxRedirects: 0 });
  if (response.status() >= 300 && response.status() < 400) return route.continue();
  const headers = { ...response.headers() };
  delete headers["strict-transport-security"];
  const csp = headers["content-security-policy"];
  if (csp !== undefined) {
    headers["content-security-policy"] = csp
      .split(";")
      .map((d) => d.trim())
      .filter((d) => d !== "" && d !== "upgrade-insecure-requests")
      .join("; ");
  }
  return route.fulfill({ response, headers });
}

test.beforeEach(async ({ context, browserName }) => {
  if (browserName !== "webkit") return;
  await context.route("**/*", withoutHttpsUpgrade);
});

async function signIn(page: Page, browserName: string) {
  if (browserName !== "webkit") return loginAsOwner(page, seed);
  await page.goto("/login");
  await page.getByLabel("I am using my invited email address").check();
  await page.locator("#login-email").fill(seed.ownerEmail);
  const seen = await listMessageIds(seed.ownerEmail);
  await page.getByRole("button", { name: /send magic link/i }).click();
  const link = await waitForMagicLink(seed.ownerEmail, E2E_APP_ORIGIN, { excludeIds: seen });
  const landed = await page.context().request.get(link);
  expect(new URL(landed.url()).pathname, "the magic link signs in and lands on /dashboard").toBe("/dashboard");
}

async function typeMondayChromium(page: Page, opens: Locator, closes: Locator) {
  await opens.focus();
  await page.keyboard.type("0830AM");
  await closes.focus();
  await page.keyboard.type("0445PM");
  await expect(opens).toHaveValue("08:30");
  await expect(closes).toHaveValue("16:45");
}

async function enterMondayWebKit(opens: Locator, closes: Locator) {
  test.info().annotations.push({
    type: "engine-limit",
    description: "typed time segments are not editable in Playwright's Linux WebKit (probe run 40147321228); values set with fill()",
  });
  await opens.fill("08:30");
  await expect(opens).toHaveValue("08:30");
  await closes.fill("16:45");
  await expect(closes).toHaveValue("16:45");
}

test.describe("weekly hours: shared studio state", () => {
  test.describe.configure({ mode: "serial" });

  test("an owner types Monday's hours with the keyboard, saves, and they survive a reload", async ({
    page,
    browserName,
  }) => {
    await signIn(page, browserName);
    await page.goto("/settings/availability");
    await openDay(page, "Monday");

    const opens = page.getByLabel("Monday opens");
    const closes = page.getByLabel("Monday closes");
    await expect(opens).toHaveAttribute("type", "time");

    await (browserName === "webkit" ? enterMondayWebKit(opens, closes) : typeMondayChromium(page, opens, closes));

    await page.getByRole("button", { name: /^Save$/ }).click();
    await expect
      .poll(async () => hours(await getStudioWeeklyDefaults(seed.studioId))[1])
      .toBe("08:30-16:45");

    await page.reload();
    await openDay(page, "Monday");
    await expect(page.getByLabel("Monday opens")).toHaveValue("08:30");
    await expect(page.getByLabel("Monday closes")).toHaveValue("16:45");
  });

  test("re-saving an existing day without an edit leaves the stored week unchanged", async ({
    page,
    browserName,
  }) => {
    await signIn(page, browserName);
    await page.goto("/settings/availability");
    await page.getByRole("button", { name: /Weekdays 10/ }).click();
    await page.getByRole("button", { name: /^Replace$/ }).click();
    await expect
      .poll(async () => hours(await getStudioWeeklyDefaults(seed.studioId))[2])
      .toBe("10:00-18:00");
    const before = hours(await getStudioWeeklyDefaults(seed.studioId));

    await openDay(page, "Tuesday");
    await expect(page.getByLabel("Tuesday opens")).toHaveValue("10:00");
    await expect(page.getByLabel("Tuesday closes")).toHaveValue("18:00");
    await page.getByRole("button", { name: /^Save$/ }).click();
    await expect(page.getByLabel("Tuesday opens")).toBeHidden();

    expect(hours(await getStudioWeeklyDefaults(seed.studioId))).toEqual(before);
  });

  test.describe("touch", () => {
    test.use({ hasTouch: true, viewport: { width: 834, height: 1194 } });

    test("a tap reaches the hour field and focuses it; nothing overlays it", async ({ page, browserName }) => {
      await signIn(page, browserName);
      await page.goto("/settings/availability");
      await page.getByRole("button", { name: "Edit Wednesday" }).tap();
      const opens = page.getByLabel("Wednesday opens");
      await opens.tap();
      await expect(opens).toBeFocused();
      await expect(opens).toHaveAttribute("type", "time");
    });

    test("iPad-sized touch: an edited day saves and survives a reload", async ({ page, browserName }) => {
      await signIn(page, browserName);
      await page.goto("/settings/availability");
      await page.getByRole("button", { name: "Edit Thursday" }).tap();
      await page.getByLabel("Thursday opens").fill("07:15");
      await page.getByLabel("Thursday closes").fill("15:45");
      await page.getByRole("button", { name: /^Save$/ }).tap();
      await expect
        .poll(async () => hours(await getStudioWeeklyDefaults(seed.studioId))[4])
        .toBe("07:15-15:45");
      await page.reload();
      await page.getByRole("button", { name: "Edit Thursday" }).tap();
      await expect(page.getByLabel("Thursday opens")).toHaveValue("07:15");
      await expect(page.getByLabel("Thursday closes")).toHaveValue("15:45");
    });
  });

  test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test("phone-sized touch: both hour fields are reachable inside the viewport, the page does not scroll sideways, and an edit saves", async ({
      page,
      browserName,
    }) => {
      await signIn(page, browserName);
      await page.goto("/settings/availability");
      await page.getByRole("button", { name: "Edit Friday" }).tap();
      const opens = page.getByLabel("Friday opens");
      const closes = page.getByLabel("Friday closes");
      await opens.tap();
      await expect(opens).toBeFocused();
      await closes.tap();
      await expect(closes).toBeFocused();

      for (const field of [opens, closes]) {
        await field.scrollIntoViewIfNeeded();
        const box = await field.boundingBox();
        expect(box, "the field is laid out").not.toBeNull();
        expect(box!.x, "not clipped on the left").toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, "not clipped on the right").toBeLessThanOrEqual(390);
        expect(box!.height, "tall enough to tap").toBeGreaterThanOrEqual(36);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "no horizontal page scroll with the day editor open").toBeLessThanOrEqual(0);

      await opens.fill("06:30");
      await closes.fill("14:00");
      await page.getByRole("button", { name: /^Save$/ }).tap();
      await expect
        .poll(async () => hours(await getStudioWeeklyDefaults(seed.studioId))[5])
        .toBe("06:30-14:00");
      await page.reload();
      await page.getByRole("button", { name: "Edit Friday" }).tap();
      await expect(page.getByLabel("Friday opens")).toHaveValue("06:30");
      await expect(page.getByLabel("Friday closes")).toHaveValue("14:00");
    });
  });

  test("an owner adjusts the hour and the minute with ArrowUp and ArrowDown", async ({ page, browserName }) => {
    await signIn(page, browserName);
    await page.goto("/settings/availability");
    await openDay(page, "Wednesday");
    const opens = page.getByLabel("Wednesday opens");
    const toMinutes = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
    const before = await opens.inputValue();

    if (browserName === "webkit") {
      test.info().annotations.push({
        type: "engine-limit",
        description: "arrow keys do not edit time segments in Playwright's Linux WebKit (probe run 40147321228); values set with fill()",
      });
      const h = (Number(before.slice(0, 2)) + 1) % 24;
      const up = `${String(h).padStart(2, "0")}${before.slice(2)}`;
      await opens.fill(up);
      await expect(opens).toHaveValue(up);
      await opens.fill(before);
      await expect(opens).toHaveValue(before);
      return;
    }
    await opens.focus();
    await page.keyboard.press("ArrowUp");
    const hourUp = await opens.inputValue();
    expect(hourUp, "ArrowUp on the hour segment changes the value").not.toBe(before);
    expect(Math.abs(toMinutes(hourUp) - toMinutes(before)) % 60, "by whole hours (wrapping at midnight allowed)").toBe(0);
    await page.keyboard.press("ArrowDown");
    await expect(opens).toHaveValue(before);

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowUp");
    const minuteUp = await opens.inputValue();
    expect(minuteUp, "ArrowUp on the minute segment changes the value").not.toBe(before);
    expect(minuteUp.slice(0, 2), "the hour is untouched by a minute step").toBe(before.slice(0, 2));
    await page.keyboard.press("ArrowDown");
    await expect(opens).toHaveValue(before);
  });
});

const REPRO_VIEWPORTS = [
  { name: "desktop Safari", viewport: { width: 1280, height: 560 }, hasTouch: false },
  { name: "iPad", viewport: { width: 834, height: 1194 }, hasTouch: true },
] as const;

for (const vp of REPRO_VIEWPORTS) {
  test.describe(`webkit hour fields: ${vp.name}`, () => {
    test.use({ viewport: vp.viewport, hasTouch: vp.hasTouch });

    test("typing and scrolling over the hour field behave like a bare time input", async ({ page, browserName }) => {
      if (browserName !== "webkit") return;
      await signIn(page, browserName);
      await page.goto("/settings/availability");
      await openDay(page, "Monday");

      const opens = page.getByLabel("Monday opens");
      await opens.scrollIntoViewIfNeeded();
      await page.evaluate(() => {
        const c = document.createElement("input");
        c.type = "time";
        c.value = "06:00";
        c.id = "hon62-control";
        c.setAttribute("aria-label", "bare control");
        c.style.cssText = "position:fixed;top:4px;right:4px;z-index:2147483647;width:140px";
        document.body.appendChild(c);
      });
      const control = page.locator("#hon62-control");

      const startApp = await opens.inputValue();
      await control.fill(startApp);

      for (const field of [opens, control]) {
        await field.focus();
        await page.keyboard.type("08");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.type("30");
      }
      const typedApp = await opens.inputValue();
      const typedControl = await control.inputValue();

      const scrollable = await page.evaluate(
        () => document.scrollingElement!.scrollHeight > window.innerHeight + 8,
      );
      await opens.focus();
      const box = (await opens.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const y0 = await page.evaluate(() => window.scrollY);
      const valueBeforeWheel = await opens.inputValue();
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(300);
      const y1 = await page.evaluate(() => window.scrollY);
      const valueAfterWheel = await opens.inputValue();
      const stillAttached = await opens.isVisible();

      console.log(
        "HON62-REPRO " +
          JSON.stringify({
            viewport: vp.name,
            start: startApp,
            typed: { app: typedApp, control: typedControl },
            scrollable,
            scrollY: [y0, y1],
            valueBeforeWheel,
            valueAfterWheel,
            fieldStillVisible: stillAttached,
          }),
      );

      expect.soft(valueAfterWheel, "the wheel over the field must not edit it").toBe(valueBeforeWheel);
      if (scrollable) expect.soft(y1, "the wheel over the field scrolls the page").toBeGreaterThan(y0);
      expect.soft(typedApp, "the editor keeps what a bare time input keeps").toBe(typedControl);
      if (typedControl === "08:30") {
        expect.soft(typedApp, "typed 08 then 30 gives 08:30").toBe("08:30");
      } else {
        test.info().annotations.push({
          type: "engine-limit",
          description: "a bare time input did not take the typed digits either, so typed entry is not an app result here",
        });
      }
    });
  });
}
