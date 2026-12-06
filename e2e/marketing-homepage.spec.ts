import { test, expect, type Page } from "@playwright/test";

async function expectNoPageOverflow(page: Page, label: string) {
  const widths = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    widths.scrollWidth,
    `${label}: page must not scroll horizontally (scrollWidth ${widths.scrollWidth} vs clientWidth ${widths.clientWidth})`,
  ).toBeLessThanOrEqual(widths.clientWidth);
}

test.describe("marketing homepage (desktop)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("category hero, sections, USD pricing, trust, walkthrough CTA", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", {
        name: "Start the next treatment where the last one ended",
        level: 1,
      }),
    ).toBeVisible();
    await expect(page.getByText("Electrolysis practice software").first()).toBeVisible();
    await expectNoPageOverflow(page, "homepage desktop");

    const firstCta = page.getByRole("link", { name: "Request a walkthrough" }).first();
    await expect(firstCta).toBeVisible();
    expect(await firstCta.getAttribute("href")).toBe("/demo");
    await expect(page.getByText(/Book a walkthrough|Book the walkthrough/)).toHaveCount(0);

    for (const name of [
      "Before the client sits down",
      "Every area keeps its own history",
      "Each detail in its own field",
      "One record, from booking to payment",
      "Know what was used, and when",
      "How your records are kept",
      "Plans in US dollars (USD)",
      "See it with a returning client",
    ]) {
      await expect(page.getByRole("heading", { name }), `missing: ${name}`).toBeVisible();
    }

    await expect(
      page.getByText("Review the last treatment, check the settings used and chart today’s session."),
    ).toBeVisible();
    await expect(page.getByText("Records isolated by studio")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Imported history stays labelled" })).toBeVisible();

    await expect(page.getByText("Before today").first()).toBeVisible();
    await expect(page.getByText(/Maya R\./).first()).toBeVisible();

    await expect(page.getByText("US$49")).toBeVisible();
    await expect(page.getByText("$19")).toHaveCount(0);

    await expect(page.getByText("Most popular")).toHaveCount(0);
    await expect(page.getByText(/recommended/i)).toHaveCount(0);

    await expect(page.getByText("Each studio's records are kept apart")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Export your records as CSV, on every plan" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "privacy policy" })).toBeVisible();

    const signIn = page.getByRole("link", { name: "Sign in" }).first();
    await expect(signIn).toBeVisible();
    expect(await signIn.getAttribute("href")).toBe("/login");

    await page
      .getByRole("main")
      .getByRole("link", { name: "Request a walkthrough" })
      .first()
      .click();
    await page.waitForURL(/\/demo/);
  });
});

for (const vp of [
  { name: "desktop", width: 1440, height: 900, mobile: false },
  { name: "short laptop", width: 1280, height: 720, mobile: false },
  { name: "wide desktop", width: 1920, height: 1080, mobile: false },
  { name: "phone", width: 390, height: 844, mobile: true },
]) {
  test.describe(`homepage opening (${vp.name})`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.mobile, hasTouch: vp.mobile });

    test(
      vp.mobile
        ? "category, headline, sub and button stack in reading order, and the film follows inside the first screen"
        : "headline left, sub and the one button right on one bottom edge, and the film starts inside 280px",
      async ({ page }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto("/");
        await page.evaluate(() => document.fonts.ready);
        const main = page.getByRole("main");
        const parts = {
          eyebrow: main.getByText("Electrolysis practice software").first(),
          h1: main.getByRole("heading", { level: 1 }),
          sub: main.getByText(/^Each treated area keeps its own history\./),
          cta: main.getByRole("link", { name: "Request a walkthrough" }).first(),
        };
        const box = async (l: (typeof parts)[keyof typeof parts]) => {
          const b = await l.boundingBox();
          expect(b, "an opening part has no box").not.toBeNull();
          return b!;
        };
        const [e, h, s, c] = [await box(parts.eyebrow), await box(parts.h1), await box(parts.sub), await box(parts.cta)];

        const type = await parts.h1.evaluate((el) => {
          const st = getComputedStyle(el);
          const size = parseFloat(st.fontSize);
          const lh = parseFloat(st.lineHeight);
          return { size, ratio: lh / size, lines: Math.round(el.getBoundingClientRect().height / lh) };
        });
        expect(type.ratio).toBeGreaterThanOrEqual(1.08);
        if (!vp.mobile) {
          expect(type.size).toBeGreaterThanOrEqual(48);
          expect(type.size).toBeLessThanOrEqual(52);
          expect(type.lines, "the headline wraps past two lines").toBeLessThanOrEqual(2);
        }

        expect(h.y).toBeGreaterThan(e.y + e.height - 1);
        expect(Math.abs(h.x - e.x)).toBeLessThan(2);
        expect(c.y).toBeGreaterThan(s.y + s.height - 1);
        expect(Math.abs(c.x - s.x)).toBeLessThan(2);

        if (vp.mobile) {
          expect(s.y).toBeGreaterThan(h.y + h.height - 1);
          expect(Math.abs(s.x - h.x)).toBeLessThan(2);
          expect(c.height).toBeGreaterThanOrEqual(44);
          expect(c.width).toBeGreaterThanOrEqual(s.width - 1);
        } else {
          expect(s.x, "the sub is not beside the headline").toBeGreaterThan(h.x + h.width);
          expect(s.y, "the sub has dropped below the headline").toBeLessThan(h.y + h.height);
          expect(
            Math.abs(c.y + c.height - (h.y + h.height)),
            "the row's two sides do not share a bottom edge",
          ).toBeLessThan(3);
        }

        const frameBox = await page.locator("main figure > div").first().boundingBox();
        expect(frameBox, "film frame has no box").not.toBeNull();
        const frame = frameBox!;
        const rowBottom = Math.max(c.y + c.height, h.y + h.height);
        expect(frame.y).toBeGreaterThan(rowBottom);
        expect(frame.y - rowBottom, "a gap opened between the opening and the film").toBeLessThanOrEqual(40);
        if (!vp.mobile) expect(frame.y, `the film starts ${frame.y}px down`).toBeLessThanOrEqual(280);
        const shown = (Math.min(frame.y + frame.height, vp.height) - frame.y) / frame.height;
        expect(shown, "less than half the film is in the first screen").toBeGreaterThanOrEqual(0.5);

        if (!vp.mobile) {
          const band = await page.locator('main section[data-tone="band"]').first().evaluate((el) => {
            const own = getComputedStyle(el);
            const layer = getComputedStyle(el, "::before");
            return {
              background: own.backgroundColor,
              clip: layer.backgroundClip,
              rise: parseFloat(layer.paddingTop),
              top: el.getBoundingClientRect().top,
            };
          });
          expect(band.background, "the band paints its own background at its top edge").toBe("rgba(0, 0, 0, 0)");
          expect(band.clip).toBe("content-box");
          expect(Math.abs(band.top - frame.y), "the film no longer starts at the band's top").toBeLessThan(1);
          expect(Math.abs(band.rise - frame.height / 2), "the band does not rise halfway up the film").toBeLessThan(2);
        }

        expect(await parts.cta.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        if (!vp.mobile) {
          await expect(page.getByRole("banner").getByRole("link", { name: "Request a walkthrough" })).toHaveCount(0);
        }
        const onFirstScreen = await page.getByRole("link", { name: "Request a walkthrough" }).evaluateAll(
          (els) =>
            els.filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 && !el.closest("[inert]");
            }).length,
        );
        expect(onFirstScreen, "the first screen does not hold exactly one walkthrough request").toBe(1);
        await expectNoPageOverflow(page, `homepage opening (${vp.name})`);
      },
    );
  });
}

test.describe("header request on the other pages (desktop)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("pricing, a feature page and the privacy policy keep the header's request", async ({ page }) => {
    for (const path of ["/pricing", "/features/treatment-memory", "/privacy"]) {
      await page.goto(path);
      const headerCta = page.getByRole("banner").getByRole("link", { name: "Request a walkthrough" });
      await expect(headerCta, `${path} lost the header's request`).toBeVisible();
      expect(await headerCta.getAttribute("href")).toBe("/demo");
      expect(await headerCta.evaluate((el) => getComputedStyle(el).backgroundColor), "the header button is filled").toBe(
        "rgba(0, 0, 0, 0)",
      );
    }
  });
});

test.describe("marketing homepage (mobile)", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("fits the phone; menu exposes the CTA and sign in", async ({ page }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", {
        name: "Start the next treatment where the last one ended",
        level: 1,
      }),
    ).toBeVisible();
    await expectNoPageOverflow(page, "homepage mobile");

    await expect(page.getByText("Before today").first()).toBeVisible();

    await page.getByRole("button", { name: "Menu" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("link", { name: "Request a walkthrough" })).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Sign in" })).toBeVisible();
    await expectNoPageOverflow(page, "homepage mobile menu open");
  });

  test("the menu takes focus, gives it back on Escape, and its links go where they say", async ({ page }) => {
    await page.goto("/");
    const trigger = page.getByRole("button", { name: "Menu" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Site navigation" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(page.locator('[role="dialog"]')).toHaveAttribute("inert", "");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toBeFocused();

    await trigger.click();
    for (const link of await dialog.getByRole("link").all()) {
      const b = await link.boundingBox();
      expect(b!.height, `${await link.textContent()} is under 44px`).toBeGreaterThanOrEqual(44);
    }
    await dialog.getByRole("link", { name: "Pricing" }).click();
    await page.waitForURL(/\/pricing$/);
    await expect(page.getByRole("heading", { level: 1, name: "Plans in US dollars (USD)" })).toBeVisible();
  });
});
