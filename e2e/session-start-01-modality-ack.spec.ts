import { test, expect, type Page } from "@playwright/test";

import { seedE2eStudio, seedE2eClient, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 20_000;

async function withSlowAction(
  page: Page,
  delayMs: number,
  body: () => Promise<void>,
): Promise<void> {
  const match = (url: URL) => url.pathname.startsWith("/clients");
  await page.route(match, async (route, request) => {
    if (request.method() === "POST") {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    await route.continue();
  });
  try {
    await body();
  } finally {
    await page.unroute(match);
  }
}

async function box(page: Page, modality: string) {
  const b = await page.locator(`[data-modality="${modality}"]`).boundingBox();
  if (!b) throw new Error(`no box for ${modality}`);
  return { w: Math.round(b.width), h: Math.round(b.height) };
}

async function openPicker(page: Page): Promise<{ seed: E2eSeed; clientId: string }> {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await loginAsOwner(page, seed);
  await page.goto(`/clients/${clientId}/sessions/new`);
  await expect(page.locator("form[data-hydrated='true']")).toBeAttached({
    timeout: T,
  });
  return { seed, clientId };
}

test.describe("SESSION-START-01 — pressing a modality is acknowledged", () => {
  test("the hydration precondition is real: the SERVER does not send it", async ({
    page,
  }) => {
    const { clientId } = await openPicker(page);
    const html = await (
      await page.request.get(`/clients/${clientId}/sessions/new`)
    ).text();
    expect(
      html.includes("<form"),
      "sanity: the fetched document must actually be the picker page",
    ).toBe(true);
    expect(
      html.includes("data-hydrated"),
      "the server sent data-hydrated — the hydration wait is vacuous",
    ).toBe(false);
    await expect(page.locator("form[data-hydrated='true']")).toBeAttached();
  });

  test("idle: neither card claims to be working", async ({ page }) => {
    await openPicker(page);

    const electro = page.locator('[data-modality="electrolysis"]');
    const laser = page.locator('[data-modality="laser"]');

    await expect(electro).toBeVisible({ timeout: T });
    await expect(electro).toBeEnabled();
    await expect(laser).toBeEnabled();
    await expect(electro).not.toHaveAttribute("aria-busy", "true");
    await expect(laser).not.toHaveAttribute("aria-busy", "true");
  });

  test("pressed: the chosen card announces, the sibling locks, and nothing moves", async ({
    page,
  }) => {
    await openPicker(page);

    const electro = page.locator('[data-modality="electrolysis"]');
    const laser = page.locator('[data-modality="laser"]');
    await expect(electro).toBeVisible({ timeout: T });

    const electroBefore = await box(page, "electrolysis");
    const laserBefore = await box(page, "laser");

    await withSlowAction(page, 3_000, async () => {
      await electro.click();

      await expect(electro).toHaveAttribute("aria-busy", "true", { timeout: T });

      await expect(electro).toBeDisabled();

      await expect(laser).toBeDisabled();
      await expect(laser).not.toHaveAttribute("aria-busy", "true");

      const electroDuring = await box(page, "electrolysis");
      const laserDuring = await box(page, "laser");
      expect(electroDuring.h).toBe(electroBefore.h);
      expect(electroDuring.w).toBe(electroBefore.w);
      expect(laserDuring.h).toBe(laserBefore.h);
      expect(laserDuring.w).toBe(laserBefore.w);
    });

    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/i, { timeout: T });
  });

  test("pressing Laser acknowledges LASER, and the session really is laser", async ({
    page,
  }) => {
    await openPicker(page);

    const electro = page.locator('[data-modality="electrolysis"]');
    const laser = page.locator('[data-modality="laser"]');
    await expect(laser).toBeVisible({ timeout: T });

    await withSlowAction(page, 3_000, async () => {
      await laser.click();

      await expect(laser).toHaveAttribute("aria-busy", "true", { timeout: T });
      await expect(laser).toBeDisabled();

      await expect(electro).not.toHaveAttribute("aria-busy", "true");
      await expect(electro).toBeDisabled();

      await expect(
        laser.locator('span[aria-hidden="true"]', { hasText: "Starting session" }),
      ).toBeVisible();
      await expect(
        electro.locator('span[aria-hidden="true"]', { hasText: "Starting session" }),
      ).toHaveCount(0);
    });

    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/i, { timeout: T });

    await expect(page.getByText("Fluence").first()).toBeVisible({ timeout: T });
  });

  test("at 390px, where the cards stack, neither card changes size", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPicker(page);

    const electro = page.locator('[data-modality="electrolysis"]');
    const laser = page.locator('[data-modality="laser"]');
    await expect(electro).toBeVisible({ timeout: T });

    const topOf = (m: string) =>
      page
        .locator(`[data-modality="${m}"]`)
        .evaluate((el) => Math.round(el.getBoundingClientRect().top));

    const electroBefore = await box(page, "electrolysis");
    const laserBefore = await box(page, "laser");
    const laserTopBefore = await topOf("laser");

    await withSlowAction(page, 3_000, async () => {
      await electro.click();
      await expect(electro).toHaveAttribute("aria-busy", "true", { timeout: T });

      const electroDuring = await box(page, "electrolysis");
      const laserDuring = await box(page, "laser");
      expect(electroDuring.h).toBe(electroBefore.h);
      expect(electroDuring.w).toBe(electroBefore.w);
      expect(laserDuring.h).toBe(laserBefore.h);

      expect(await topOf("laser")).toBe(laserTopBefore);
    });

    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/i, { timeout: T });
  });

  for (const surface of [
    { name: "desktop", width: 1280, height: 800 },
    { name: "mobile 390px", width: 390, height: 844 },
  ] as const) {
    test(`${surface.name}: the press is confirmed before its result arrives`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: surface.width, height: surface.height });
      await openPicker(page);

      const electro = page.locator('[data-modality="electrolysis"]');
      await expect(electro).toBeVisible({ timeout: T });
      await expect(electro).toBeEnabled();

      await page.evaluate(() => {
        const el = document.querySelector('[data-modality="electrolysis"]');
        if (!el) throw new Error("no electrolysis card");
        const w = window as unknown as {
          __ack: { pressedAt: number | null; busyAt: number | null };
        };
        w.__ack = { pressedAt: null, busyAt: null };
        el.addEventListener(
          "click",
          () => {
            w.__ack.pressedAt = performance.now();
          },
          { capture: true, once: true },
        );
        const mo = new MutationObserver(() => {
          if (el.getAttribute("aria-busy") === "true" && w.__ack.busyAt === null) {
            w.__ack.busyAt = performance.now();
            mo.disconnect();
          }
        });
        mo.observe(el, { attributes: true, attributeFilter: ["aria-busy"] });
      });

      const HELD_MS = 3_000;
      await withSlowAction(page, HELD_MS, async () => {
        await electro.click();

        await expect(
          page.getByRole("button", { name: /Electrolysis/i }),
        ).toHaveAttribute("aria-busy", "true", { timeout: T });

        const ack = await page.evaluate(() => {
          const w = window as unknown as {
            __ack: { pressedAt: number | null; busyAt: number | null };
          };
          return w.__ack;
        });
        expect(ack.pressedAt, "the press was never observed").not.toBeNull();
        expect(ack.busyAt, "aria-busy never committed").not.toBeNull();
        const elapsed = (ack.busyAt as number) - (ack.pressedAt as number);
        console.log(`[SESSION-START-01] ${surface.name} press -> aria-busy: ${elapsed.toFixed(1)}ms`);

        expect(
          elapsed,
          `press -> aria-busy took ${elapsed.toFixed(1)}ms — an acknowledgement that waits for its own result is the regression this catches`,
        ).toBeLessThan(1_000);

        const overlay = electro.locator('span[aria-hidden="true"]', {
          hasText: "Starting session",
        });
        await expect(overlay).toBeVisible();
      });

      await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/i, { timeout: T });
    });
  }

  test("the card is keyboard-reachable and shows its focus", async ({ page }) => {
    await openPicker(page);
    const electro = page.locator('[data-modality="electrolysis"]');
    await expect(electro).toBeVisible({ timeout: T });

    await electro.focus();
    const ring = await electro.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { width: cs.outlineWidth, shadow: cs.boxShadow };
    });
    expect(
      ring.shadow !== "none" || parseFloat(ring.width || "0") > 0,
      "the modality card must paint a visible focus ring",
    ).toBe(true);
  });
});
