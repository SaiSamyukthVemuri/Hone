import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eClientWithPreviousAreas,
  seedE2eIntake,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 60_000;

type Dest = { heading: RegExp; url: (clientId: string, extra?: string) => string };

async function holdNavigation(
  page: Page,
  matches: (url: URL) => boolean,
  opts: { holdPrefetch?: boolean } = {},
) {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let held = 0;
  let documentRequests = 0;

  await page.route(
    (url) => matches(url),
    async (route) => {
      const headers = route.request().headers();
      if (headers["next-router-prefetch"] === "1") {
        if (opts.holdPrefetch) {
          held += 1;
          await gate;
        }
      } else if (headers["rsc"] === "1") {
        held += 1;
        await gate;
      } else if (route.request().resourceType() === "document") {
        documentRequests += 1;
        held += 1;
        await gate;
      }
      await route.continue();
    },
  );

  return {
    held: () => held,
    documentRequests: () => documentRequests,
    release: () => open(),
  };
}

const ack = (control: Locator): Locator => control.locator("[data-link-pending]");

async function seedFixture() {
  const seed = await seedE2eStudio();
  const { clientId, previousSessionId } =
    await seedE2eClientWithPreviousAreas(seed);
  const olderIntakeId = await seedE2eIntake(seed.studioId, clientId, "reviewed");
  const latestIntakeId = await seedE2eIntake(
    seed.studioId,
    clientId,
    "submitted",
  );
  return { seed, clientId, previousSessionId, olderIntakeId, latestIntakeId };
}

async function proveAcknowledgement(
  page: Page,
  opts: {
    control: Locator;
    matches: (url: URL) => boolean;
    holdPrefetch?: boolean;
    destinationHeading: Locator;
    expectUrl: string;
    survivesFor?: number;
  },
) {
  const gate = await holdNavigation(page, opts.matches, {
    holdPrefetch: opts.holdPrefetch,
  });

  let navigations = 0;
  const onNav = (frame: import("@playwright/test").Frame) => {
    if (frame === page.mainFrame()) navigations += 1;
  };
  page.on("framenavigated", onNav);

  await page.evaluate(() => {
    (window as unknown as Record<string, unknown>).__navAckStamp = "alive";
  });

  await opts.control.click();

  await expect(ack(opts.control)).toBeVisible({ timeout: 10_000 });
  await expect(opts.destinationHeading).toHaveCount(0);

  if (opts.survivesFor) {
    await page.waitForTimeout(opts.survivesFor);
    await expect(ack(opts.control)).toBeVisible();
    await expect(opts.destinationHeading).toHaveCount(0);
  }

  expect(gate.held(), "the gate never held a request").toBeGreaterThan(0);

  gate.release();

  await expect(opts.destinationHeading.first()).toBeVisible({ timeout: 20_000 });
  expect(page.url()).toContain(opts.expectUrl);

  page.off("framenavigated", onNav);
  await page.unrouteAll({ behavior: "ignoreErrors" });

  return { navigations, documentRequests: gate.documentRequests() };
}

test.describe("RESP-CLIENT-INTAKE-01: the clinical navigation slice acknowledges", () => {
  test.setTimeout(T * 3);

  test("Client Profile → Log session acknowledges before the session page exists", async ({
    page,
  }) => {
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}`);

    const control = page.getByRole("link", { name: "+ Log session" });
    await expect(control).toBeVisible();

    const { navigations } = await proveAcknowledgement(page, {
      control,
      matches: (url) => url.pathname === `/clients/${clientId}/sessions/new`,
      holdPrefetch: true,
      destinationHeading: page.getByRole("heading", { name: "New session" }),
      expectUrl: `/clients/${clientId}/sessions/new`,
      survivesFor: 600,
    });

    expect(navigations).toBe(1);
  });

  test("Client Profile → previous session acknowledges before the chart exists", async ({
    page,
  }) => {
    const { seed, clientId, previousSessionId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}?tab=sessions`);

    const control = page.getByRole("link", { name: "Open session" }).first();
    await expect(control).toBeVisible();

    const { navigations } = await proveAcknowledgement(page, {
      control,
      matches: (url) =>
        url.pathname === `/clients/${clientId}/sessions/${previousSessionId}`,
      holdPrefetch: true,
      destinationHeading: page.getByRole("heading", {
        name: "electrolysis session",
      }),
      expectUrl: `/clients/${clientId}/sessions/${previousSessionId}`,
      survivesFor: 600,
    });
    expect(navigations).toBe(1);
  });

  test("Client Profile → View intake acknowledges before the intake exists", async ({
    page,
  }) => {
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}?tab=health`);

    const control = page.getByRole("link", { name: "View intake" }).first();
    await expect(control).toBeVisible();

    const { navigations } = await proveAcknowledgement(page, {
      control,
      matches: (url) => url.pathname === `/clients/${clientId}/intake`,
      holdPrefetch: true,
      destinationHeading: page.getByRole("heading", {
        name: "Intake history",
        exact: true,
      }),
      expectUrl: `/clients/${clientId}/intake`,
      survivesFor: 600,
    });
    expect(navigations).toBe(1);
  });

  test("Intake → back to client acknowledges before the profile exists", async ({
    page,
  }) => {
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake`);

    const control = page.getByRole("link", { name: /^←/ }).first();
    await expect(control).toBeVisible();

    const { navigations } = await proveAcknowledgement(page, {
      control,
      matches: (url) => url.pathname === `/clients/${clientId}`,
      holdPrefetch: true,
      destinationHeading: page.getByRole("link", { name: "+ Log session" }),
      expectUrl: `/clients/${clientId}`,
      survivesFor: 600,
    });
    expect(navigations).toBe(1);
  });
});

test.describe("RESP-CLIENT-INTAKE-01: the two raw anchors are soft navigations now", () => {
  test.setTimeout(T * 3);

  test("Add skin & hair analysis: RSC soft navigation, document NOT replaced", async ({
    page,
  }) => {
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}`);

    const control = page.getByRole("link", { name: "Add skin & hair analysis" });
    await expect(control).toBeVisible();

    expect(await control.getAttribute("href")).toBe(
      `/clients/${clientId}?tab=treatment`,
    );

    let rsc = 0;
    let documents = 0;
    page.on("request", (req) => {
      if (!req.url().includes(`/clients/${clientId}`)) return;
      const h = req.headers();
      if (h["next-router-prefetch"] === "1") return;
      if (h["rsc"] === "1") rsc += 1;
      else if (req.resourceType() === "document") documents += 1;
    });

    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__navAckStamp = "alive";
    });

    await control.click();
    await page.waitForURL((u) => u.search === "?tab=treatment", {
      timeout: 20_000,
    });
    await expect(
      page.getByRole("heading", { name: "Consultation notes", exact: true }),
    ).toBeVisible({ timeout: 20_000 });

    expect(rsc, "the tap must go through the client router").toBeGreaterThan(0);
    expect(documents, "no full document load").toBe(0);
    const stamp = await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__navAckStamp ?? null,
    );
    expect(stamp, "the document must survive the navigation").toBe("alive");

    expect(new URL(page.url()).search).toBe("?tab=treatment");
  });

  test("Intake history View version: RSC soft navigation, document NOT replaced", async ({
    page,
  }) => {
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}/intake`);

    const control = page.getByRole("link", { name: "View version" }).last();
    await expect(control).toBeVisible();

    let rsc = 0;
    let documents = 0;
    page.on("request", (req) => {
      if (!req.url().includes(`/clients/${clientId}/intake`)) return;
      const h = req.headers();
      if (h["next-router-prefetch"] === "1") return;
      if (h["rsc"] === "1") rsc += 1;
      else if (req.resourceType() === "document") documents += 1;
    });

    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__navAckStamp = "alive";
    });

    const href = await control.getAttribute("href");
    expect(href).toMatch(
      new RegExp(`^/clients/${clientId}/intake\\?intake=[0-9a-f-]{36}$`),
    );

    await control.click();
    await page.waitForURL((u) => u.search.startsWith("?intake="), {
      timeout: 20_000,
    });

    expect(rsc, "the tap must go through the client router").toBeGreaterThan(0);
    expect(documents, "no full document load").toBe(0);
    const stamp = await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__navAckStamp ?? null,
    );
    expect(stamp, "the document must survive the navigation").toBe("alive");

    expect(page.url()).toContain(href!);
    expect(new URL(page.url()).searchParams.get("intake")).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });
});

test.describe("RESP-CLIENT-INTAKE-01: the proof discriminates", () => {
  test.setTimeout(T * 3);

  test("a bare <Link> outside the slice does NOT acknowledge", async ({
    page,
  }) => {
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}`);

    const edit = page.getByRole("link", { name: "← Clients", exact: true }).first();
    await expect(edit).toBeVisible();

    const gate = await holdNavigation(
      page,
      (url) => url.pathname === "/clients",
      { holdPrefetch: true },
    );
    await edit.click();
    await page.waitForTimeout(800);

    expect(gate.held(), "the gate never held a request").toBeGreaterThan(0);
    await expect(ack(edit)).toHaveCount(0);

    gate.release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("re-selecting the intake already on screen leaves no stuck pending mark", async ({
    page,
  }) => {
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);

    await page.goto(`/clients/${clientId}/intake`);
    const first = page.getByRole("link", { name: "View version" }).first();
    await expect(first).toBeVisible();
    await first.click();
    await page.waitForURL((u) => u.search.startsWith("?intake="), {
      timeout: 20_000,
    });

    const currentUrl = page.url();
    const sameRow = page.getByRole("link", { name: "View version" }).first();
    const href = await sameRow.getAttribute("href");
    expect(currentUrl).toContain(href!);

    await sameRow.click();
    await page.waitForTimeout(1500);

    await expect(ack(sameRow)).toHaveCount(0);
    expect(page.url()).toBe(currentUrl);
  });
});

test.describe("RESP-CLIENT-INTAKE-01: mobile and reduced motion", () => {
  test.setTimeout(T * 3);

  test("the 390px Treatment Photos link acknowledges", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}?tab=photos`);

    const control = page.getByRole("link", { name: "Open treatment photos" });
    await expect(control).toBeVisible();

    const { navigations } = await proveAcknowledgement(page, {
      control,
      matches: (url) => url.pathname === `/clients/${clientId}/images`,
      holdPrefetch: true,
      destinationHeading: page.getByRole("heading", { name: "Treatment Photos" }),
      expectUrl: `/clients/${clientId}/images`,
      survivesFor: 600,
    });
    expect(navigations).toBe(1);
  });

  test("the desktop Treatment Photos link acknowledges", async ({ page }) => {
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}?tab=photos`);

    const control = page.getByRole("link", { name: "Open treatment photos" });
    await expect(control).toBeVisible();

    const { navigations } = await proveAcknowledgement(page, {
      control,
      matches: (url) => url.pathname === `/clients/${clientId}/images`,
      holdPrefetch: true,
      destinationHeading: page.getByRole("heading", { name: "Treatment Photos" }),
      expectUrl: `/clients/${clientId}/images`,
      survivesFor: 600,
    });
    expect(navigations).toBe(1);
  });

  test("the section switcher owns exactly one live region, and the links nest theirs", async ({
    page,
  }) => {
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}`);

    const nav = page.getByRole("navigation", {
      name: "Client profile sections",
    });
    await expect(nav).toBeVisible();

    await expect(nav.locator(':scope > [role="status"]')).toHaveCount(1);
    await expect(nav.locator('[role="status"]')).toHaveCount(1);
    await expect(nav.locator('[role="status"]:not(:empty)')).toHaveCount(0);
  });

  test("reduced motion keeps the mark and drops only the rotation", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { seed, clientId } = await seedFixture();
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${clientId}`);

    const control = page.getByRole("link", { name: "+ Log session" });
    await expect(control).toBeVisible();

    const gate = await holdNavigation(
      page,
      (url) => url.pathname === `/clients/${clientId}/sessions/new`,
      { holdPrefetch: true },
    );
    await control.click();

    const mark = ack(control);
    await expect(mark).toBeVisible({ timeout: 10_000 });
    expect(gate.held(), "the gate never held a request").toBeGreaterThan(0);

    const cls = (await mark.getAttribute("class")) ?? "";
    expect(cls).toContain("rounded-full");
    expect(cls).toContain("motion-reduce:animate-none");

    expect(
      await page.evaluate(
        () => matchMedia("(prefers-reduced-motion: reduce)").matches,
      ),
    ).toBe(true);

    gate.release();
    await expect(
      page.getByRole("heading", { name: "New session" }),
    ).toBeVisible({ timeout: 20_000 });
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});
