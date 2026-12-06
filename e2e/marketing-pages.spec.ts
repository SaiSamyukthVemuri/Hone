import { test, expect, type Page } from "@playwright/test";

const ROUTES: { path: string; h1: string }[] = [
  { path: "/", h1: "Start the next treatment where the last one ended" },
  { path: "/pricing", h1: "Plans in US dollars (USD)" },
  { path: "/electrolysis-software", h1: "Electrolysis software built around the treatment record" },
  { path: "/features/treatment-memory", h1: "See the last treatment before the client sits down" },
  { path: "/features/booking-calendar", h1: "Booking connected to the treatment record" },
  { path: "/features/charting-records", h1: "Electrolysis charting for each treated area" },
  { path: "/resources", h1: "Guides for running an electrolysis practice" },
  { path: "/resources/electrolysis-treatment-record-checklist", h1: "What to record in an electrolysis treatment record" },
  { path: "/resources/moving-an-electrolysis-practice-from-paper-records", h1: "Moving an electrolysis practice from paper records" },
  { path: "/demo", h1: "See it with a returning client" },
];

async function noOverflow(page: Page, label: string) {
  const w = await page.evaluate(() => ({
    s: document.documentElement.scrollWidth,
    c: document.documentElement.clientWidth,
  }));
  expect(w.s, `${label}: no horizontal overflow`).toBeLessThanOrEqual(w.c);
}

test.describe("marketing routes are public + well-formed", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const route of ROUTES) {
    test(`${route.path} — 200, one H1, landmarks`, async ({ page }) => {
      const resp = await page.goto(route.path);
      expect(resp?.status(), `${route.path} status`).toBe(200);
      expect(page.url(), `${route.path} not redirected to login`).not.toContain("/login");
      await expect(page.getByRole("heading", { level: 1, name: route.h1 })).toBeVisible();
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page.locator("header").first()).toBeVisible();
      await expect(page.locator("main")).toBeVisible();
      await expect(page.locator("footer")).toBeVisible();
      await noOverflow(page, `${route.path} desktop`);
    });
  }
});

test.describe("marketing routes fit small screens", () => {
  test.use({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });

  for (const route of ROUTES) {
    test(`${route.path} — no phone overflow`, async ({ page }) => {
      await page.goto(route.path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await noOverflow(page, `${route.path} mobile`);
    });
  }
});

test.describe("reduced motion", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("content is fully visible with prefers-reduced-motion", async ({ browser }) => {
    const ctx = await browser.newContext({ reducedMotion: "reduce" });
    const page = await ctx.newPage();
    await page.goto("/");
    await expect(page.getByText("Before today").first()).toBeVisible();
    await expect(page.getByText(/Increase spacing/).first()).toBeVisible();
    await ctx.close();
  });
});

const FILM_URL = /\/film\/hone-treatment-memory-v3-1\.mp4/;

test.describe("the product film on /demo", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("/demo — nothing is fetched, and no video exists, until someone asks", async ({ page }) => {
    const hits: string[] = [];
    page.on("request", (r) => {
      if (FILM_URL.test(r.url())) hits.push(r.url());
    });

    await page.goto("/demo");
    await expect(page.getByRole("button", { name: /^Play:/ })).toBeVisible();
    await expect(page.locator("video")).toHaveCount(0);
    await page.waitForLoadState("networkidle");
    expect(
      hits,
      `the film was fetched on /demo before anyone pressed play: ${hits.join(", ")}`,
    ).toHaveLength(0);
  });

  test("/demo — keyboard play hands focus to the Pause control, and the film plays", async ({ page }) => {
    await page.goto("/demo");

    const play = page.getByRole("button", { name: /^Play:/ });
    await expect(play).toBeVisible();
    await play.focus();
    await page.keyboard.press("Enter");

    const pause = page.getByRole("button", { name: "Pause the product film" });
    await expect(pause).toBeFocused();
    expect(
      await page.evaluate(() => document.activeElement?.tagName ?? ""),
      "focus fell out of the film when the start button unmounted",
    ).toBe("BUTTON");

    const video = page.locator("video");
    await expect
      .poll(async () => video.evaluate((v) => (v as HTMLVideoElement).currentTime), { timeout: 20_000 })
      .toBeGreaterThan(0.2);
  });
});

for (const vp of [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
]) {
  test.describe(`/demo request form (${vp.name})`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.mobile, hasTouch: vp.mobile });

    test("the first field is in the first screen, and every field meets the touch floor", async ({ page }) => {
      await page.goto("/demo");
      const name = page.getByLabel(/^Your name/);
      await expect(name).toBeVisible();
      const b = await name.boundingBox();
      expect(b!.y + b!.height, "the form's first field is below the first screen").toBeLessThan(vp.height);
      for (const field of await page.locator("#request input:not([type=radio]), #request textarea").all()) {
        const fb = await field.boundingBox();
        expect(fb!.height, "a field is under 44px").toBeGreaterThanOrEqual(44);
      }
      await name.focus();
      expect(await name.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    });
  });
}

test.describe("/demo request form: errors and submission", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("names each missing or wrong field beside it, then submits and says what happens next", async ({ page }) => {
    await page.goto("/demo");
    const form = page.locator("#request");
    const submit = form.getByRole("button", { name: "Request my walkthrough" });
    const name = form.getByLabel(/^Your name/);
    const email = form.getByLabel(/^Email/);

    await submit.click();
    await expect(form.getByText("Enter your name.")).toBeVisible();
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(name).toBeFocused();
    await expect(email).toHaveAttribute("aria-invalid", "true");

    await name.fill("Walkthrough Test");
    await email.fill("not-an-address");
    await submit.click();
    await expect(form.getByText("Enter your name.")).toHaveCount(0);
    await expect(form.getByText("Enter an email address we can reply to.")).toBeVisible();
    await expect(email).toBeFocused();

    await email.fill(`walkthrough-${Date.now()}@example.test`);
    await form.locator('label[for="practice_type-electrolysis"]').click();
    await expect(form.getByLabel("Electrolysis only")).toBeChecked();
    await submit.click();
    await expect(
      form.getByText("Thanks, we'll be in touch within one business day to set up your walkthrough."),
    ).toBeVisible({ timeout: 15_000 });
    await expect(form.getByText(/no automatic booking/i)).toBeVisible();
  });
});

test.describe("legal pages share the marketing shell", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  for (const path of ["/privacy", "/terms"]) {
    test(`${path} — the marketing header and footer, one H1, nothing past the edge`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page.getByRole("banner").getByRole("link", { name: "Hone" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Records", exact: true })).toHaveCount(0);
      const dialog = page.locator('[role="dialog"]');
      await expect(dialog).toHaveAttribute("inert", "");
      await page.getByRole("button", { name: "Menu" }).click();
      await expect(page.getByRole("dialog", { name: "Site navigation" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Close" })).toBeFocused();
      await page.keyboard.press("Escape");
      await noOverflow(page, `${path} phone`);
    });
  }
});
