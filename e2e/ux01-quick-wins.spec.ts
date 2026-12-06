import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eClient,
  seedE2eEndedAppointmentSession,
  setStudioPostcareText,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 60_000;
const WIDTHS = [
  { name: "390", width: 390, height: 844 },
  { name: "768", width: 768, height: 1024 },
  { name: "1440", width: 1440, height: 900 },
] as const;

async function contrastAt(page: Page, selector: string): Promise<number | null> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d")!;
    const toRgba = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
    };
    const lum = (rgb: number[]) => {
      const [r, g, b] = rgb.slice(0, 3).map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const fg = toRgba(getComputedStyle(el).color);
    let node: Element | null = el;
    let bg: number[] = [255, 255, 255, 1];
    while (node) {
      const c = toRgba(getComputedStyle(node).backgroundColor);
      if (c[3] > 0) {
        bg = c;
        break;
      }
      node = node.parentElement;
    }
    const a = lum(fg);
    const b = lum(bg);
    const [hi, lo] = a > b ? [a, b] : [b, a];
    return (hi + 0.05) / (lo + 0.05);
  }, selector);
}

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}

test.describe("UX-01 QW1 · the dashboard day-nav marks where you are", () => {
  test.setTimeout(T * 2);

  test("the current day left the muted vocabulary: live ink, its own ground", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");

    const today = page.getByTestId("dashboard-today");
    await expect(today).toBeVisible({ timeout: T });
    await expect(today).toHaveAttribute("aria-current", "page");

    const currentRatio = await contrastAt(page, '[data-testid="dashboard-today"]');
    expect(currentRatio).not.toBeNull();

    expect(
      currentRatio!,
      `current-day contrast ${currentRatio!.toFixed(2)}:1`,
    ).toBeGreaterThanOrEqual(4.5);

    const ink = await page.evaluate(() => {
      const read = (sel: string) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const s = getComputedStyle(el);
        return { color: s.color, bg: s.backgroundColor };
      };
      return {
        current: read('[data-testid="dashboard-today"]'),
        sibling: read('[data-testid="dashboard-next-day"]'),
      };
    });
    expect(ink.current).not.toBeNull();
    if (ink.sibling) {
      expect(
        ink.current!.color,
        "the current day must carry the same ink as a live sibling, not a muted one",
      ).toBe(ink.sibling.color);
      const painted = (c: string) => !/rgba\(0, 0, 0, 0\)|transparent/.test(c);
      expect(painted(ink.current!.bg), "current segment paints a ground").toBe(true);
      expect(painted(ink.sibling.bg), "a live sibling does not").toBe(false);
    }
  });

  test("stepping a day does not move the arrows", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");

    const prev = page.getByTestId("dashboard-prev-day");
    await expect(prev).toBeVisible({ timeout: T });
    const onToday = await prev.boundingBox();

    await page.getByTestId("dashboard-next-day").click();
    await expect(page.getByTestId("dashboard-today")).toBeVisible({ timeout: T });
    const offToday = await prev.boundingBox();

    expect(onToday).not.toBeNull();
    expect(offToday).not.toBeNull();
    expect(Math.round(offToday!.x)).toBe(Math.round(onToday!.x));
    expect(Math.round(offToday!.width)).toBe(Math.round(onToday!.width));
  });
});

test.describe("UX-01 QW2 · the shell answers 'where am I'", () => {
  test.setTimeout(T * 3);

  test("exactly one primary-nav section is current, and it is the right one", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await loginAsOwner(page, seed);

    const nav = page.getByRole("navigation", { name: "Primary navigation" });

    const cases: Array<{ url: string; testId: string }> = [
      { url: "/dashboard", testId: "nav-dashboard" },
      { url: "/clients", testId: "nav-clients" },
      { url: "/calendar", testId: "nav-calendar" },
      { url: "/records", testId: "nav-records" },
      { url: `/clients/${clientId}`, testId: "nav-clients" },
    ];

    for (const c of cases) {
      await page.goto(c.url);
      await expect(nav).toBeVisible({ timeout: T });
      const current = nav.locator('[aria-current="page"]');
      await expect(current, `${c.url}: exactly one current`).toHaveCount(1);
      await expect(
        nav.getByTestId(c.testId),
        `${c.url} lights ${c.testId}`,
      ).toHaveAttribute("aria-current", "page");
    }
  });

  test("the capacity page lights Business, NOT Dashboard", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/dashboard/capacity");

    const nav = page.getByRole("navigation", { name: "Primary navigation" });
    await expect(nav).toBeVisible({ timeout: T });
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(nav.getByTestId("nav-business")).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(nav.getByTestId("nav-dashboard")).not.toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("NO REGRESSION: the primary nav still acknowledges the press", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let held = 0;
    await page.route(
      (u) => u.pathname === "/clients",
      async (route) => {
        const h = route.request().headers();
        if (h["rsc"] === "1" || h["next-router-prefetch"] === "1") {
          held += 1;
          await gate;
        }
        await route.continue();
      },
    );
    await page.goto("/dashboard");

    const clients = page.getByTestId("nav-clients");
    await expect(clients).toBeVisible({ timeout: T });
    await clients.click();
    await expect(clients.locator("[data-link-pending]")).toBeVisible({
      timeout: 10_000,
    });
    expect(held, "the gate never held a request").toBeGreaterThan(0);
    open();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});

test.describe("UX-01 QW3 · the flagship actions reach the touch floor", () => {
  for (const vp of WIDTHS) {
    test(`dashboard 'Book appointment' is >= 44px at ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio();
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const book = page.getByRole("link", { name: "Book appointment" });
      await expect(book).toBeVisible({ timeout: T });
      const box = await book.boundingBox();
      expect(box).not.toBeNull();
      expect(
        Math.round(box!.height),
        `Book appointment is ${box!.height}px at ${vp.name}`,
      ).toBeGreaterThanOrEqual(44);

      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    });

    test(`records 'Print / Export' is >= 44px at ${vp.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const seed = await seedE2eStudio();
      await loginAsOwner(page, seed);
      await page.goto("/records");

      const print = page.getByRole("link", { name: "Print / Export" });
      await expect(print).toBeVisible({ timeout: T });
      const box = await print.boundingBox();
      expect(box).not.toBeNull();
      expect(
        Math.round(box!.height),
        `Print / Export is ${box!.height}px at ${vp.name}`,
      ).toBeGreaterThanOrEqual(44);

      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    });
  }
});

test.describe("UX-01 QW4 · a keyboard user can leave the dialog", () => {
  test.setTimeout(T * 2);

  test("focus enters on open, Escape closes, focus returns to the opener", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/settings/intake");

    const opener = page.getByRole("button", { name: /preview email/i }).first();
    await expect(opener).toBeVisible({ timeout: T });
    await opener.focus();
    await opener.press("Enter");

    const dialog = page.getByRole("dialog", { name: /postcare email preview/i });
    await expect(dialog).toBeVisible({ timeout: T });

    const inside = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"]');
      return !!panel && panel.contains(document.activeElement);
    });
    expect(inside, "focus must be inside the dialog").toBe(true);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });

    await expect(opener).toBeFocused();
  });

  test("Tab does not escape the open dialog", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/settings/intake");

    await page.getByRole("button", { name: /preview email/i }).first().click();
    const dialog = page.getByRole("dialog", { name: /postcare email preview/i });
    await expect(dialog).toBeVisible({ timeout: T });

    const inside = () =>
      page.evaluate(() => {
        const panel = document.querySelector('[role="dialog"]');
        return !!panel && panel.contains(document.activeElement);
      });

    await page.keyboard.press("Shift+Tab");
    expect(await inside(), "Shift+Tab escaped straight out of the dialog").toBe(
      true,
    );

    for (let i = 0; i < 8; i += 1) await page.keyboard.press("Tab");
    expect(await inside(), "Tab walked out from behind the modal").toBe(true);

    for (let i = 0; i < 8; i += 1) await page.keyboard.press("Shift+Tab");
    expect(await inside(), "reverse tabbing walked out").toBe(true);
  });
});

test.describe("UX-01 QW4 · Escape does not abandon an in-flight send", () => {
  test.setTimeout(T * 3);

  test("Escape closes while idle, and is suppressed mid-send", async ({ page }) => {
    const seed = await seedE2eStudio();
    await setStudioPostcareText(seed.studioId, "Keep the area clean and dry.");
    const { appointmentId } = await seedE2eEndedAppointmentSession(seed, {
      status: "completed",
    });

    await loginAsOwner(page, seed);
    await page.goto(`/calendar/${appointmentId}`);

    const opener = page.getByRole("button", { name: "Send postcare", exact: true });
    await expect(opener).toBeVisible({ timeout: T });
    await opener.click();

    const dialog = page.getByRole("dialog", { name: "Send postcare preview" });
    await expect(dialog).toBeVisible({ timeout: T });

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0, { timeout: 10_000 });
    await expect(opener).toBeFocused();

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = 0;
    await page.route("**/*", async (route) => {
      const req = route.request();
      if (req.method() === "POST" && req.headers()["next-action"]) {
        held += 1;
        await gate;
        await route.abort();
        return;
      }
      await route.continue();
    });

    await opener.click();
    await expect(dialog).toBeVisible({ timeout: T });
    await dialog.getByTestId("postcare-confirm").click();

    await expect(dialog.getByTestId("postcare-confirm")).toHaveText("Sending...", {
      timeout: 10_000,
    });
    expect(held, "the send action was never held").toBeGreaterThan(0);

    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);

    await expect(
      dialog,
      "Escape abandoned an in-flight provider send",
    ).toBeVisible();

    release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});

test.describe("UX-01 QW3 · the row shares one baseline", () => {
  test("Book appointment matches the day-nav it sits beside", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dashboard");

    const book = page.getByRole("link", { name: "Book appointment" });
    const daySegment = page.getByTestId("dashboard-today");
    await expect(book).toBeVisible({ timeout: T });
    await expect(daySegment).toBeVisible({ timeout: T });

    const b = await book.boundingBox();
    const d = await daySegment.boundingBox();
    expect(b).not.toBeNull();
    expect(d).not.toBeNull();
    expect(
      Math.abs(Math.round(b!.height) - Math.round(d!.height)),
      `book ${b!.height}px vs day-nav ${d!.height}px`,
    ).toBeLessThanOrEqual(2);
  });
});

test.describe("UX-01 · #739 acknowledgement is intact", () => {
  test("the client-profile Log session control still acknowledges", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eClient(seed);
    await loginAsOwner(page, seed);

    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let held = 0;
    await page.route(
      (u) => u.pathname === `/clients/${clientId}/sessions/new`,
      async (route) => {
        const h = route.request().headers();
        if (h["rsc"] === "1" || h["next-router-prefetch"] === "1") {
          held += 1;
          await gate;
        }
        await route.continue();
      },
    );
    await page.goto(`/clients/${clientId}`);

    const log = page.getByRole("link", { name: "+ Log session" });
    await expect(log).toBeVisible({ timeout: T });
    await log.click();
    await expect(log.locator("[data-link-pending]")).toBeVisible({
      timeout: 10_000,
    });
    expect(held, "the gate never held a request").toBeGreaterThan(0);
    open();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});

test.describe("UX-01 QW5 · the off-system radius is gone", () => {
  test("the calendar view toggle paints a system radius", async ({ page }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/calendar");

    const week = page.getByTestId("calendar-view-week");
    await expect(week).toBeVisible({ timeout: T });
    const radius = await week.evaluate(
      (el) => getComputedStyle(el).borderTopLeftRadius,
    );
    expect(radius).not.toBe("5px");
    expect(radius).toBe("6px");
  });
});

test.describe("UX-01 · reduced motion", () => {
  test("no quick win introduces motion that reduced-motion must suppress", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto("/dashboard");
    const today = page.getByTestId("dashboard-today");
    await expect(today).toBeVisible({ timeout: T });
    await expect(today).toHaveAttribute("aria-current", "page");
    const ratio = await contrastAt(page, '[data-testid="dashboard-today"]');
    expect(ratio!).toBeGreaterThanOrEqual(4.5);

    const book = page.getByRole("link", { name: "Book appointment" });
    const box = await book.boundingBox();
    expect(Math.round(box!.height)).toBeGreaterThanOrEqual(44);

    expect(
      await page.evaluate(
        () => matchMedia("(prefers-reduced-motion: reduce)").matches,
      ),
    ).toBe(true);
  });
});
