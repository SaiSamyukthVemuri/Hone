import { expect, test, type Locator, type Page } from "@playwright/test";
import { loginAsOwner } from "./helpers/flows";
import { seedE2eStudio, sql, type E2eSeed } from "./helpers/seed";

const HOLD_MS = 3_000;

let seed: E2eSeed;

test.beforeAll(async () => {
  seed = await seedE2eStudio();
});

async function authUserId(email: string): Promise<string> {
  const rows = await sql<{ id: string }>(
    `select id::text as id from auth.users where email = $1`,
    [email],
  );
  return rows[0]!.id;
}

async function liveSessionCount(userId: string): Promise<number> {
  const rows = await sql<{ n: string }>(
    `select count(*)::text as n from auth.sessions where user_id = $1::uuid`,
    [userId],
  );
  return Number(rows[0]!.n);
}

async function holdActions(
  page: Page,
  opts: { onRelease?: "abort" | "continue" } = {},
) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const onRelease = opts.onRelease ?? "abort";
  const state = { held: 0 };
  let first = true;
  let markDuplicate!: () => void;
  const duplicateSeen = new Promise<void>((r) => (markDuplicate = r));
  let markSettled!: () => void;
  const firstSettled = new Promise<void>((r) => (markSettled = r));
  const isAction = (r: { method(): string; headers(): Record<string, string> }) =>
    r.method() === "POST" && Boolean(r.headers()["next-action"]);
  page.on("requestfinished", (r) => {
    if (isAction(r)) markSettled();
  });
  page.on("requestfailed", (r) => {
    if (isAction(r)) markSettled();
  });
  await page.route("**/*", async (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.headers()["next-action"]) {
      state.held += 1;
      if (first) {
        first = false;
        await gate;
        if (onRelease === "abort") {
          await route.abort();
          return;
        }
      } else {
        markDuplicate();
      }
    }
    await route.continue();
  });
  let releasedContinued = false;

  return {
    state,
    duplicateSeen,
    firstSettled,
    release: () => {
      if (onRelease === "continue") releasedContinued = true;
      release();
    },
    unroute: async () => {
      if (releasedContinued) {
        await Promise.race([
          firstSettled,
          new Promise<void>((_, reject) =>
            setTimeout(
              () =>
                reject(
                  new Error(
                    "holdActions: tearing down with a released real logout still in flight. " +
                      "Wait for /login or for gate.firstSettled before unroute(), or use the " +
                      "default onRelease: 'abort' where completion is irrelevant.",
                  ),
                ),
              15_000,
            ),
          ),
        ]);
      }
      await page.unrouteAll({ behavior: "ignoreErrors" });
    },
  };
}

async function bg(control: Locator): Promise<string> {
  return control.evaluate((el) => getComputedStyle(el).backgroundColor);
}

type Surface = {
  name: string;
  use: Parameters<typeof test.use>[0];
  trigger: string;
  formId: string;
  open: (page: Page) => Promise<Locator>;
};

const SURFACES: Surface[] = [
  {
    name: "desktop AccountMenu",
    use: { viewport: { width: 1280, height: 900 } },
    trigger: "Open account menu",
    formId: "signout-account",
    open: async (page) => {
      await page.getByRole("button", { name: "Open account menu" }).click();
      return page.getByRole("navigation", { name: "Account menu" });
    },
  },
  {
    name: "phone-width MobileMenu",
    trigger: "Open navigation menu",
    formId: "signout-mobile",
    use: {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 3,
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    },
    open: async (page) => {
      await page.getByRole("button", { name: "Open navigation menu" }).click();
      return page.getByRole("navigation", { name: "Mobile navigation" });
    },
  },
];

for (const surface of SURFACES) {
  test.describe(`SIGNOUT-02 · ${surface.name}`, () => {
    test.use(surface.use);

    test("the in-flight action is reported, and success is never claimed", async ({
      page,
    }) => {
      const userId = await authUserId(seed.ownerEmail);
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const gate = await holdActions(page);
      const panel = await surface.open(page);
      const control = panel.getByRole("button", { name: "Sign out" });
      await expect(control).toBeVisible();

      await control.click({ noWaitAfter: true });

      const busy = panel.locator("[data-signout-pending]");
      await expect(busy).toBeVisible({ timeout: 5_000 });
      await expect(busy).toHaveText("Signing out…");
      await expect(busy).toBeDisabled();
      await expect(busy).toHaveAttribute("aria-busy", "true");

      expect(
        page.url(),
        "the practitioner was moved to /login before the action answered",
      ).not.toMatch(/\/login/);
      expect(
        await liveSessionCount(userId),
        "the session was reported gone while the action was still in flight",
      ).toBeGreaterThan(0);
      await expect(panel, "the panel unmounted mid-flight").toBeVisible();

      gate.release();
      await gate.unroute();
    });

    test("only one logout ever reaches the wire", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const gate = await holdActions(page, { onRelease: "continue" });
      const panel = await surface.open(page);
      const control = panel.getByRole("button", { name: "Sign out" });
      const box = (await control.boundingBox())!;
      await control.click({ noWaitAfter: true });
      await expect(panel.locator("[data-signout-pending]")).toBeVisible({
        timeout: 5_000,
      });

      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

      expect(
        gate.state.held,
        "a second logout dispatched while the first was still in flight",
      ).toBe(1);

      gate.release();

      await page.waitForURL(/\/login/, { timeout: 20_000 });

      await Promise.race([
        gate.duplicateSeen,
        new Promise((r) => setTimeout(r, 4_000)),
      ]);

      expect(
        gate.state.held,
        "a second logout reached the wire — in total, counted through the drain",
      ).toBe(1);

      await gate.unroute();
    });

    test("three presses inside ONE browser task dispatch exactly one logout", async ({
      page,
    }) => {
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const gate = await holdActions(page, { onRelease: "continue" });
      const panel = await surface.open(page);
      await expect(panel.getByRole("button", { name: "Sign out" })).toBeVisible();

      const pressed = await page.evaluate((formId) => {
        const button = document.querySelector<HTMLButtonElement>(
          `button[form="${formId}"]`,
        );
        if (!button) return { found: false, disabledAfterFirst: null as boolean | null };
        button.click();
        const disabledAfterFirst = button.disabled;
        button.click();
        button.click();
        return { found: true, disabledAfterFirst };
      }, surface.formId);

      expect(pressed.found, "the sign-out control was not found by its form id").toBe(
        true,
      );
      expect(
        pressed.disabledAfterFirst,
        "the control was already disabled inside the task, so this test was not in the pre-effect window",
      ).toBe(false);

      await expect(panel.locator("[data-signout-pending]")).toBeVisible({
        timeout: 5_000,
      });
      expect(
        gate.state.held,
        "presses inside the pre-effect window queued extra logouts",
      ).toBe(1);

      gate.release();
      await page.waitForURL(/\/login/, { timeout: 20_000 });
      await Promise.race([
        gate.duplicateSeen,
        new Promise((r) => setTimeout(r, 3_000)),
      ]);
      expect(
        gate.state.held,
        "more than one logout reached the wire after a same-task triple press",
      ).toBe(1);

      await gate.unroute();
    });

    test("a rapid double-press with real input dispatches exactly one logout", async ({
      page,
    }) => {
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const gate = await holdActions(page, { onRelease: "continue" });
      const panel = await surface.open(page);
      const control = panel.getByRole("button", { name: "Sign out" });
      const box = (await control.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;

      await page.mouse.click(x, y);
      await page.mouse.click(x, y);
      await page.mouse.click(x, y);

      await expect(panel.locator("[data-signout-pending]")).toBeVisible({
        timeout: 5_000,
      });
      expect(gate.state.held, "a rapid double-press queued a second logout").toBe(1);

      gate.release();
      await page.waitForURL(/\/login/, { timeout: 20_000 });
      await Promise.race([
        gate.duplicateSeen,
        new Promise((r) => setTimeout(r, 3_000)),
      ]);
      expect(
        gate.state.held,
        "more than one logout reached the wire after a rapid double-press",
      ).toBe(1);

      await gate.unroute();
    });

    test("the panel cannot be dismissed out from under a logout", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const gate = await holdActions(page, { onRelease: "continue" });
      const panel = await surface.open(page);
      await panel.getByRole("button", { name: "Sign out" }).click({ noWaitAfter: true });

      const busy = panel.locator("[data-signout-pending]");
      await expect(busy).toBeVisible({ timeout: 5_000 });

      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      await expect(panel, "Escape dismissed the panel mid-logout").toBeVisible();
      await expect(busy, "the acknowledgement was lost to Escape").toBeVisible();

      await page.mouse.click(4, 4);
      await page.waitForTimeout(300);
      await expect(panel, "an outside click dismissed the panel mid-logout").toBeVisible();

      await page
        .getByRole("button", { name: surface.trigger })
        .click({ noWaitAfter: true, force: true });
      await page.waitForTimeout(300);
      await expect(panel, "the trigger closed the panel mid-logout").toBeVisible();

      await expect(busy).toHaveText("Signing out…");
      await expect(busy).toBeDisabled();
      await expect(busy).toHaveAttribute("aria-busy", "true");

      gate.release();
      await page.waitForURL(/\/login/, { timeout: 20_000 });
      await Promise.race([
        gate.duplicateSeen,
        new Promise((r) => setTimeout(r, 4_000)),
      ]);
      expect(
        gate.state.held,
        "a second logout reached the wire after the panel was pushed at",
      ).toBe(1);

      await gate.unroute();
    });

    test("no menu destination can open a document while signing out", async ({
      page,
      context,
    }) => {
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const gate = await holdActions(page, { onRelease: "continue" });
      const panel = await surface.open(page);

      const before = await panel.getByRole("link").count();
      expect(before, "the menu renders destinations before the logout").toBeGreaterThan(0);

      await panel.getByRole("button", { name: "Sign out" }).click({ noWaitAfter: true });
      await expect(panel.locator("[data-signout-pending]")).toBeVisible({ timeout: 5_000 });

      await expect
        .poll(() => panel.getByRole("link").count(), {
          timeout: 10_000,
          message: "a real anchor survived into the in-flight state",
        })
        .toBe(0);
      expect(
        await panel.locator("a[href]").count(),
        "an element still carries a navigable href while signing out",
      ).toBe(0);

      const held = panel.locator('[aria-disabled="true"]');
      expect(
        await held.count(),
        "the destinations vanished instead of being held",
      ).toBeGreaterThan(0);
      await expect(held.first()).toBeVisible();

      const target = held.first();
      const urlBefore = page.url();
      const pagesBefore = context.pages().length;
      await target.click({ force: true, noWaitAfter: true }).catch(() => {});
      await target.click({ force: true, modifiers: ["ControlOrMeta"], noWaitAfter: true }).catch(() => {});
      await target.click({ force: true, button: "middle", noWaitAfter: true }).catch(() => {});
      await page.waitForTimeout(600);

      expect(page.url(), "a held destination navigated this document").toBe(urlBefore);
      expect(
        context.pages().length,
        "a held destination opened a NEW document, where the shell rebuilds with signingOut=false",
      ).toBe(pagesBefore);

      gate.release();
      await page.waitForURL(/\/login/, { timeout: 20_000 });
      await Promise.race([
        gate.duplicateSeen,
        new Promise((r) => setTimeout(r, 3_000)),
      ]);
      expect(
        gate.state.held,
        "the logout did not dispatch exactly once",
      ).toBe(1);

      await gate.unroute();
    });

    test("the state belongs to the action, not to a timer", async ({ page }) => {
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const gate = await holdActions(page);
      const panel = await surface.open(page);
      await panel.getByRole("button", { name: "Sign out" }).click({ noWaitAfter: true });

      const busy = panel.locator("[data-signout-pending]");
      await expect(busy).toBeVisible({ timeout: 5_000 });
      await page.waitForTimeout(HOLD_MS);
      await expect(busy, "the pending state expired on its own").toBeVisible();
      await expect(busy).toHaveText("Signing out…");

      gate.release();
      await gate.unroute();
    });
  });
}

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

type Shell = {
  name: string;
  size: { width: number; height: number };
  trigger: string;
  nav: string;
};
const DESKTOP_SHELL: Shell = {
  name: "desktop",
  size: DESKTOP,
  trigger: "Open account menu",
  nav: "Account menu",
};
const PHONE_SHELL: Shell = {
  name: "phone",
  size: PHONE,
  trigger: "Open navigation menu",
  nav: "Mobile navigation",
};

for (const [from, to] of [
  [DESKTOP_SHELL, PHONE_SHELL],
  [PHONE_SHELL, DESKTOP_SHELL],
] as const) {
  test.describe(`SIGNOUT-02c · ${from.name} logout, then cross to ${to.name}`, () => {
    test(`the ${to.name} shell does not offer a second logout`, async ({ page }) => {
      await page.setViewportSize(from.size);
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");

      const gate = await holdActions(page, { onRelease: "continue" });

      await page.getByRole("button", { name: from.trigger }).click();
      const fromPanel = page.getByRole("navigation", { name: from.nav });
      await fromPanel.getByRole("button", { name: "Sign out" }).click({ noWaitAfter: true });
      await expect(fromPanel.locator("[data-signout-pending]")).toBeVisible({
        timeout: 5_000,
      });

      await page.setViewportSize(to.size);
      await page.waitForTimeout(400);

      await page.getByRole("button", { name: to.trigger }).click();
      const toPanel = page.getByRole("navigation", { name: to.nav });
      await expect(toPanel).toBeVisible({ timeout: 10_000 });

      const control = toPanel.getByRole("button", { name: /Signing out|Sign out/ });
      await expect(control).toBeVisible({ timeout: 10_000 });
      await expect(
        control,
        `the ${to.name} shell exposed an enabled Sign out while a logout was in flight`,
      ).toBeDisabled();
      await expect(control).toHaveText("Signing out…");
      await expect(control).toHaveAttribute("aria-busy", "true");

      expect(
        await toPanel.locator("a[href]").count(),
        `the ${to.name} shell left a navigable destination during the logout`,
      ).toBe(0);

      gate.release();
      await page.waitForURL(/\/login/, { timeout: 20_000 });
      await Promise.race([
        gate.duplicateSeen,
        new Promise((r) => setTimeout(r, 3_000)),
      ]);
      expect(
        gate.state.held,
        "more than one logout reached the wire across the breakpoint crossing",
      ).toBe(1);

      await gate.unroute();
    });
  });
}

test.describe("SIGNOUT-02c · both shells restore after settlement", () => {
  test("a settled logout leaves neither shell holding the flag", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");

    const gate = await holdActions(page, { onRelease: "continue" });
    await page.getByRole("button", { name: DESKTOP_SHELL.trigger }).click();
    await page
      .getByRole("navigation", { name: DESKTOP_SHELL.nav })
      .getByRole("button", { name: "Sign out" })
      .click({ noWaitAfter: true });
    await expect(page.locator("[data-signout-pending]")).toBeVisible({ timeout: 5_000 });

    gate.release();
    await page.waitForURL(/\/login/, { timeout: 20_000 });

    expect(
      await page.locator("[data-signout-pending]").count(),
      '"Signing out…" survived into the post-logout page',
    ).toBe(0);

    await gate.unroute();
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");

    for (const shell of [DESKTOP_SHELL, PHONE_SHELL]) {
      await page.setViewportSize(shell.size);
      await page.waitForTimeout(300);
      await page.getByRole("button", { name: shell.trigger }).click();
      const panel = page.getByRole("navigation", { name: shell.nav });
      await expect(panel).toBeVisible({ timeout: 10_000 });
      await expect(
        panel.getByRole("button", { name: "Sign out" }),
        `the ${shell.name} shell is still held after the logout settled`,
      ).toBeEnabled();
      expect(
        await panel.getByRole("link").count(),
        `the ${shell.name} shell never restored its destinations`,
      ).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
    }
  });
});

test.describe("SIGNOUT-02 · the press is confirmed before any JS", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    test(`the active step paints, and differs from hover (prefers-reduced-motion: ${reducedMotion})`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");
      await page.getByRole("button", { name: "Open account menu" }).click();
      const control = page
        .getByRole("navigation", { name: "Account menu" })
        .getByRole("button", { name: "Sign out" });
      await expect(control).toBeVisible();

      await control.hover();
      await page.waitForTimeout(250);
      const hovered = await bg(control);

      const box = (await control.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(250);
      const pressed = await bg(control);

      await page.mouse.move(box.x + box.width / 2, box.y - 200);
      await page.mouse.up();

      expect(
        pressed,
        `press (${pressed}) must differ from hover (${hovered}) under reduced-motion: ${reducedMotion}`,
      ).not.toBe(hovered);
    });
  }
});

test.describe("SIGNOUT-02 · the harness does not poison the next test", () => {
  test("unroute() BLOCKS until a released real logout has settled", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");

    const gate = await holdActions(page, { onRelease: "continue" });
    let settled = false;
    void gate.firstSettled.then(() => {
      settled = true;
    });

    await page.getByRole("button", { name: DESKTOP_SHELL.trigger }).click();
    await page
      .getByRole("navigation", { name: DESKTOP_SHELL.nav })
      .getByRole("button", { name: "Sign out" })
      .click({ noWaitAfter: true });
    await expect(page.locator("[data-signout-pending]")).toBeVisible({ timeout: 5_000 });

    gate.release();
    expect(
      settled,
      "the logout had already settled at release, so this test cannot prove unroute() waits",
    ).toBe(false);

    await gate.unroute();

    expect(
      settled,
      "unroute() returned while a released real logout was still in flight — the next test's session is now racing it",
    ).toBe(true);
  });
});
