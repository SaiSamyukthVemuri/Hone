import { test, expect, type Page } from "@playwright/test";

import { seedE2eStudio, seedE2eClient, sql, type E2eSeed } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 20_000;

async function seedArchivedClient(page: Page): Promise<{ seed: E2eSeed; clientId: string }> {
  const seed = await seedE2eStudio();
  const { clientId } = await seedE2eClient(seed);
  await sql(`update public.clients set archived_at = now() where id = $1`, [clientId]);
  await loginAsOwner(page, seed);
  return { seed, clientId };
}

async function withSlowAction(
  page: Page,
  delayMs: number,
  body: () => Promise<void>,
): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith("/clients"),
    async (route, request) => {
      if (request.method() === "POST") {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      await route.continue();
    },
  );
  try {
    await body();
  } finally {
    await page.unroute((url) => url.pathname.startsWith("/clients"));
  }
}

const editUnarchive = (page: Page) =>
  page.getByRole("button", { name: /Unarchive client|Unarchiving/ });
const listUnarchive = (page: Page) =>
  page.getByRole("button", { name: /^Unarchive$|Unarchiving/ });

test.describe("UI-04 unarchive reports its own progress", () => {
  test("edit page: the control is on the touch floor and shows a focus ring", async ({
    page,
  }) => {
    const { clientId } = await seedArchivedClient(page);
    await page.goto(`/clients/${clientId}/edit`);

    const btn = editUnarchive(page);
    await expect(btn).toBeVisible({ timeout: T });

    const box = await btn.evaluate((el) => ({
      w: (el as HTMLElement).offsetWidth,
      h: (el as HTMLElement).offsetHeight,
    }));
    expect(box.h).toBeGreaterThanOrEqual(44);

    await btn.focus();
    const ring = await btn.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { width: cs.outlineWidth, shadow: cs.boxShadow };
    });
    expect(
      ring.shadow !== "none" || parseFloat(ring.width || "0") > 0,
      `focus produced no visible ring: ${JSON.stringify(ring)}`,
    ).toBe(true);
  });

  test("edit page: busy is announced, and the label swap is the ONLY change", async ({
    page,
  }) => {
    const { clientId } = await seedArchivedClient(page);
    await page.goto(`/clients/${clientId}/edit`);

    const btn = editUnarchive(page);
    await expect(btn).toBeVisible({ timeout: T });

    const before = await btn.evaluate((el) => ({
      w: (el as HTMLElement).offsetWidth,
      h: (el as HTMLElement).offsetHeight,
    }));

    await withSlowAction(page, 1_500, async () => {
      await btn.click();

      await expect(btn).toHaveAttribute("aria-busy", "true", { timeout: T });
      await expect(btn).toBeDisabled();

      const during = await btn.evaluate((el) => ({
        w: (el as HTMLElement).offsetWidth,
        h: (el as HTMLElement).offsetHeight,
        text: (el.textContent ?? "").trim(),
      }));

      expect(during.h).toBe(before.h);
      expect(during.text).toBe("Unarchiving…");
    });

    await expect
      .poll(
        async () => {
          const rows = await sql<{ archived_at: string | null }>(
            `select archived_at from public.clients where id = $1`,
            [clientId],
          );
          return rows[0]?.archived_at;
        },
        { timeout: T },
      )
      .toBeNull();
  });

  test("list row: the busy state cannot change the control's box at all", async ({
    page,
  }) => {
    const { clientId } = await seedArchivedClient(page);
    await page.goto("/clients?view=archived");

    const btn = listUnarchive(page).first();
    await expect(btn).toBeVisible({ timeout: T });

    const before = await btn.evaluate((el) => ({
      w: (el as HTMLElement).offsetWidth,
      h: (el as HTMLElement).offsetHeight,
    }));

    await withSlowAction(page, 1_500, async () => {
      await btn.click();
      await expect(btn).toHaveAttribute("aria-busy", "true", { timeout: T });
      await expect(btn).toBeDisabled();

      const during = await btn.evaluate((el) => ({
        w: (el as HTMLElement).offsetWidth,
        h: (el as HTMLElement).offsetHeight,
      }));
      expect(during).toEqual(before);
    });

    await expect
      .poll(
        async () => {
          const rows = await sql<{ archived_at: string | null }>(
            `select archived_at from public.clients where id = $1`,
            [clientId],
          );
          return rows[0]?.archived_at;
        },
        { timeout: T },
      )
      .toBeNull();
  });

  test("the list control relaxes to 32px only where the pointer is PRECISE", async ({
    page,
  }) => {
    await seedArchivedClient(page);
    await page.goto("/clients?view=archived");
    const btn = listUnarchive(page).first();
    await expect(btn).toBeVisible({ timeout: T });

    const fine = await btn.evaluate((el) => (el as HTMLElement).offsetHeight);
    expect(fine).toBe(32);
    // No filler assertion here. The earlier version ended with
    // `expect(clientId).toBeTruthy()`, added only to consume an otherwise-unused
    // variable — a fake assertion written to satisfy a linter, which Codex
    // rightly flagged. A truthy UUID proves nothing about this control; the
    // height above is the entire claim, and the mutation is asserted in the
    // tests that actually perform it.
  });

  test("390px: the list control does not overflow the row", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedArchivedClient(page);
    await page.goto("/clients?view=archived");

    const btn = listUnarchive(page).first();
    await expect(btn).toBeVisible({ timeout: T });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("UI-04 on a touch device", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("the list control reaches the 44px floor where the pointer is COARSE", async ({
    page,
  }) => {
    await seedArchivedClient(page);
    await page.goto("/clients?view=archived");

    const btn = listUnarchive(page).first();
    await expect(btn).toBeVisible({ timeout: T });

    const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
    expect(coarse, "touch emulation must be in effect").toBe(true);

    const h = await btn.evaluate((el) => (el as HTMLElement).offsetHeight);
    expect(h).toBeGreaterThanOrEqual(44);
  });
});

for (const surface of ["archived list", "client edit page"] as const) {
  test(`unarchive from the ${surface} lands on the client page, with one POST and no unhandled redirect`, async ({ page }) => {
    const { clientId } = await seedArchivedClient(page);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e?.message ?? e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    let actionPosts = 0;
    page.on("request", (r) => { if (r.method() === "POST" && r.headers()["next-action"]) actionPosts += 1; });

    await page.goto(surface === "archived list" ? "/clients?view=archived" : `/clients/${clientId}/edit`);
    const btn = surface === "archived list" ? listUnarchive(page).first() : editUnarchive(page);
    await expect(btn).toBeVisible({ timeout: T });
    await btn.click();

    await expect(page).toHaveURL(new RegExp(`/clients/${clientId}$`), { timeout: T });
    await expect(page.getByTestId("client-profile-header").getByRole("heading", { level: 1 })).toBeVisible({ timeout: T });
    expect((await sql<{ archived_at: string | null }>(`select archived_at from public.clients where id = $1`, [clientId]))[0]?.archived_at).toBeNull();
    expect(actionPosts, "one server-action POST per click").toBe(1);
    expect(errors.filter((e) => /NEXT_REDIRECT/.test(e)), "no unhandled redirect error").toEqual([]);
  });
}

for (const surface of ["archived list", "client edit page"] as const) {
  test(`without JavaScript, the ${surface} form still posts to the server action`, async ({ page, browser }, testInfo) => {
    const { clientId } = await seedArchivedClient(page);
    const nojs = await browser.newContext({
      javaScriptEnabled: false,
      baseURL: testInfo.project.use.baseURL,
      storageState: await page.context().storageState(),
    });
    try {
      const p = await nojs.newPage();
      await p.goto(surface === "archived list" ? "/clients?view=archived" : `/clients/${clientId}/edit`);
      const btn = surface === "archived list" ? listUnarchive(p).first() : editUnarchive(p);
      await expect(btn).toBeVisible({ timeout: T });
      await btn.click();
      await expect
        .poll(async () => (await sql<{ archived_at: string | null }>(`select archived_at from public.clients where id = $1`, [clientId]))[0]?.archived_at, { timeout: T })
        .toBeNull();
    } finally {
      await nojs.close();
    }
  });
}
