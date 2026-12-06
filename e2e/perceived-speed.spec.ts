import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  seedE2eDashboardClient,
  seedE2eStudio,
  seedE2eTodayAppointment,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";

const T = 30_000;

async function holdNavigation(
  page: Page,
  matches: (url: URL) => boolean,
  opts: { blockPrefetch?: boolean; holdPrefetch?: boolean } = {},
) {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  let held = 0;
  let prefetchesBlocked = 0;
  let prefetchesHeld = 0;

  await page.route(
    (url) => matches(url),
    async (route) => {
      const headers = route.request().headers();
      if (headers["next-router-prefetch"] === "1") {
        if (opts.blockPrefetch) {
          prefetchesBlocked += 1;
          await route.abort();
          return;
        }
        if (opts.holdPrefetch) {
          prefetchesHeld += 1;
          held += 1;
          await gate;
        }
      } else if (headers["rsc"] === "1") {
        held += 1;
        await gate;
      }
      await route.continue();
    },
  );

  return {
    held: () => held,
    prefetchesBlocked: () => prefetchesBlocked,
    prefetchesHeld: () => prefetchesHeld,
    release() {
      open();
    },
  };
}

function tapAcknowledgement(control: Locator): Locator {
  return control.locator("[data-link-pending]");
}

async function seedTodayVisit(seed: E2eSeed, label: string) {
  const client = await seedE2eDashboardClient(seed, { label });
  const { appointmentId } = await seedE2eTodayAppointment(seed, {
    clientId: client.clientId,
    startsMinutesFromNow: 90,
    endsMinutesFromNow: 135,
    withService: true,
  });
  return { ...client, appointmentId };
}

async function provesTheTappedControlAcknowledges(
  page: Page,
  opts: { whilePending?: (page: Page) => Promise<void> } = {},
) {
  const seed = await seedE2eStudio();
  await seedTodayVisit(seed, "Perceived Speed");
  await loginAsOwner(page, seed);

  await page.goto("/dashboard");
  const today = page.getByRole("heading", {
    level: 2,
    name: "Today",
    exact: true,
  });
  const tomorrow = page.getByRole("heading", {
    level: 2,
    name: "Tomorrow",
    exact: true,
  });
  await expect(today).toBeVisible({ timeout: T });

  await page.getByTestId("dashboard-next-day").click();
  await expect(tomorrow).toBeVisible({ timeout: T });
  await expect(page.locator("[data-link-pending]")).toHaveCount(0);

  const todayLink = page.getByTestId("dashboard-today");
  await expect(todayLink).toBeVisible();

  const liveRegion = todayLink.locator('[role="status"]');
  await expect(liveRegion).toBeAttached();
  await expect(liveRegion).toHaveText("");

  const resting = await todayLink.boundingBox();
  expect(resting).not.toBeNull();
  expect(resting!.height).toBeGreaterThanOrEqual(44);

  const gate = await holdNavigation(
    page,
    (url) => url.pathname === "/dashboard",
  );
  await todayLink.click();

  await test.step("the segment the thumb is on says the day is loading", async () => {
    await expect(tapAcknowledgement(todayLink)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);

    await expect(tomorrow).toBeVisible();

    await expect(liveRegion).toHaveText("Loading day…");

    await expect(todayLink).toHaveAccessibleName(/Today/);

    expect(await todayLink.boundingBox()).toEqual(resting);

    if (opts.whilePending) await opts.whilePending(page);
  });

  await test.step("the day arrives and the control returns to rest", async () => {
    gate.release();
    await expect(today).toBeVisible({ timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    await expect(page.getByTestId("dashboard-next-day").locator('[role="status"]')).toHaveText("");
  });
}

test.describe("UI-01 perceived speed — desktop", () => {
  test("a held day navigation is acknowledged on the tapped control, and clears when it lands", async ({
    page,
  }) => {
    await provesTheTappedControlAcknowledges(page);
  });
});

async function provesSegmentChangeIsAcknowledged(page: Page) {
  const seed = await seedE2eStudio();
  const client = await seedTodayVisit(seed, "Segment Change");
  await loginAsOwner(page, seed);

  const gate = await holdNavigation(
    page,
    (url) => url.pathname.startsWith("/clients/"),
    { blockPrefetch: true },
  );

  await page.goto("/dashboard");

  const cta = page.getByTestId("today-consultation-notes").first();
  const dashboardHeading = page.getByRole("heading", { level: 1, name: "Dashboard" });
  const destination = page.getByRole("heading", { level: 1, name: client.name });

  await expect(cta).toBeVisible({ timeout: T });
  await expect(dashboardHeading).toBeVisible();
  const dashboardUrl = page.url();

  const liveRegion = cta.locator('[role="status"]');
  await expect(liveRegion).toBeAttached();
  await expect(liveRegion).toHaveText("");

  await cta.scrollIntoViewIfNeeded();
  const resting = await cta.boundingBox();
  expect(resting).not.toBeNull();
  expect(resting!.height).toBeGreaterThanOrEqual(44);

  await cta.click();

  await test.step("B: the tap is acknowledged before the destination exists", async () => {
    await expect(tapAcknowledgement(cta)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    expect(gate.prefetchesBlocked()).toBeGreaterThan(0);

    await expect(dashboardHeading).toBeVisible();
    await expect(cta).toBeVisible();

    await expect(destination).toHaveCount(0);

    await expect(liveRegion).toHaveText("Opening client…");

    await expect(cta).toHaveAccessibleName(/consultation notes/i);
    expect(await cta.boundingBox()).toEqual(resting);

    expect(page.url()).toBe(dashboardUrl);
  });

  await test.step("B: release -> destination renders, pending clears globally", async () => {
    gate.release();
    await expect(destination).toBeVisible({ timeout: T });
    const landed = new URL(page.url());
    expect(landed.pathname).toBe(`/clients/${client.clientId}`);
    expect(landed.searchParams.get("tab")).toBe("treatment");
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    await expect(liveRegion).toHaveCount(0);
  });

  await test.step("A: an ordinary navigation completes and leaves nothing behind", async () => {
    await page.unrouteAll({ behavior: "wait" });
    await page.goto("/dashboard");

    const cta2 = page.getByTestId("today-consultation-notes").first();
    await expect(cta2).toBeVisible({ timeout: T });
    await cta2.click();

    await expect(
      page.getByRole("heading", { level: 1, name: client.name }),
    ).toBeVisible({ timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    await expect(page.locator('[role="status"]:not(:empty)')).toHaveCount(0);
  });
}

test.describe("UI-01B segment change — desktop", () => {
  test("Dashboard -> Client Profile is acknowledged on the tapped control", async ({
    page,
  }) => {
    await provesSegmentChangeIsAcknowledged(page);
  });
});

test.describe("UI-01B segment change — 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("the same acknowledgement on a phone", async ({ page }) => {
    await provesSegmentChangeIsAcknowledged(page);
  });
});

test.describe("UI-01 perceived speed — 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the same acknowledgement appears on a phone, without pushing the page sideways", async ({
    page,
  }) => {
    await provesTheTappedControlAcknowledges(page, {
      whilePending: async (p) => {
        const doc = await p.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(doc.scrollWidth).toBeLessThanOrEqual(doc.clientWidth);
      },
    });
  });
});

type RowGeometry = {
  display: string;
  inFlowCount: number;
  self: { w: number; h: number };
  children: Array<{ dx: number; dy: number; w: number; h: number }>;
};

async function rowBodyGeometry(row: Locator): Promise<RowGeometry> {
  return row.evaluate((el) => {
    const round = (n: number) => Math.round(n * 100) / 100;
    const origin = el.getBoundingClientRect();
    const inFlow = [...el.children].filter(
      (c) => getComputedStyle(c).position === "static",
    );
    return {
      display: getComputedStyle(el).display,
      inFlowCount: inFlow.length,
      self: { w: round(origin.width), h: round(origin.height) },
      children: inFlow.map((c) => {
        const r = c.getBoundingClientRect();
        return {
          dx: round(r.x - origin.x),
          dy: round(r.y - origin.y),
          w: round(r.width),
          h: round(r.height),
        };
      }),
    };
  });
}

async function provesTheRowBodyAcknowledges(
  page: Page,
  opts: { whilePending?: (page: Page) => Promise<void> } = {},
) {
  const seed = await seedE2eStudio();
  const client = await seedTodayVisit(seed, "Row Body");
  await loginAsOwner(page, seed);

  const appointmentPath = `/calendar/${client.appointmentId}`;

  const gate = await holdNavigation(
    page,
    (url) => url.pathname === appointmentPath,
    { holdPrefetch: true },
  );

  await page.goto("/dashboard");

  const row = page.getByTestId("today-row-body").first();
  const dashboardHeading = page.getByRole("heading", {
    level: 1,
    name: "Dashboard",
  });
  await expect(row).toBeVisible({ timeout: T });
  await expect(dashboardHeading).toBeVisible();
  const dashboardUrl = page.url();

  const appointmentLink = row.getByTestId("today-row-appointment-link");
  const liveRegion = appointmentLink.locator('[role="status"]');
  await expect(liveRegion).toBeAttached();
  await expect(liveRegion).toHaveText("");

  const resting = await rowBodyGeometry(row);
  expect(resting.display).toBe("flex");
  expect(resting.inFlowCount).toBe(2);

  await appointmentLink.click({ position: { x: 6, y: 6 } });

  await test.step("the row the finger is on acknowledges, before the appointment exists", async () => {
    await expect(tapAcknowledgement(row)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    expect(gate.prefetchesHeld()).toBeGreaterThan(0);

    await expect(dashboardHeading).toBeVisible();
    expect(page.url()).toBe(dashboardUrl);

    await expect(liveRegion).toHaveText("Opening appointment…");

    await expect(row).toContainText(client.name);
    await expect(appointmentLink).toHaveAccessibleName(new RegExp(client.name));

    if (opts.whilePending) await opts.whilePending(page);
  });

  await test.step("...and the pending presentation moved no layout at all", async () => {
    const pending = await rowBodyGeometry(row);
    expect(pending.inFlowCount).toBe(2);
    expect(pending).toEqual(resting);
  });

  await test.step("the appointment arrives, exactly once, and the row returns to rest", async () => {
    gate.release();
    await expect(page).toHaveURL(new RegExp(`${appointmentPath}$`), {
      timeout: T,
    });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);

    await page.goBack();
    await expect(dashboardHeading).toBeVisible({ timeout: T });
  });
}

test.describe("UI-01C row body — desktop", () => {
  test("the appointment row acknowledges the tap without moving", async ({
    page,
  }) => {
    await provesTheRowBodyAcknowledges(page);
  });
});

test.describe("UI-01C row body — 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the same acknowledgement, and the same geometry, on a phone", async ({
    page,
  }) => {
    await provesTheRowBodyAcknowledges(page, {
      whilePending: async (p) => {
        const doc = await p.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(doc.scrollWidth).toBeLessThanOrEqual(doc.clientWidth);
      },
    });
  });
});

test.describe("UI-01C row body — keyboard", () => {
  test("Enter on the focused row is acknowledged and navigates once", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const client = await seedTodayVisit(seed, "Row Keyboard");
    await loginAsOwner(page, seed);

    const appointmentPath = `/calendar/${client.appointmentId}`;
    const gate = await holdNavigation(
      page,
      (url) => url.pathname === appointmentPath,
      { holdPrefetch: true },
    );

    await page.goto("/dashboard");
    const row = page.getByTestId("today-row-appointment-link").first();
    await expect(row).toBeVisible({ timeout: T });

    await row.focus();
    await expect(row).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(tapAcknowledgement(row)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    await expect(row.locator('[role="status"]')).toHaveText(
      "Opening appointment…",
    );

    gate.release();
    await expect(page).toHaveURL(new RegExp(`${appointmentPath}$`), {
      timeout: T,
    });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
  });
});

async function provesTheToolbarAcknowledges(page: Page) {
  const seed = await seedE2eStudio();
  await loginAsOwner(page, seed);

  await page.goto("/calendar");
  const range = page.getByRole("heading", { level: 1 });
  await expect(range).toBeVisible({ timeout: T });

  const urlPath = () => {
    const u = new URL(page.url());
    return `${u.pathname}${u.search}`;
  };
  const thisWeekRange = (await range.textContent())!.trim();

  const next = page.getByTestId("calendar-next");
  const prev = page.getByTestId("calendar-prev");

  await test.step("full speed first: the step nav still navigates, and leaves nothing behind", async () => {
    const nextHref = await next.getAttribute("href");
    expect(nextHref).toMatch(/^\/calendar\?week=\d{4}-\d{2}-\d{2}$/);
    await next.click();
    await expect(range).not.toHaveText(thisWeekRange, { timeout: T });
    expect(urlPath()).toBe(nextHref);
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
  });

  const nextWeekRange = (await range.textContent())!.trim();
  const backHref = await prev.getAttribute("href");

  const gate = await holdNavigation(page, (url) => url.pathname === "/calendar");
  const restingBox = await prev.boundingBox();
  expect(restingBox).not.toBeNull();
  const liveRegion = prev.locator('[role="status"]');
  await expect(liveRegion).toHaveText("");

  await prev.click();

  await test.step("the arrow the finger is on says the calendar is loading", async () => {
    await expect(tapAcknowledgement(prev)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);

    await expect(range).toHaveText(nextWeekRange);
    await expect(liveRegion).toHaveText("Loading calendar…");

    await expect(prev).toHaveAccessibleName(/Previous/);
    expect(await prev.boundingBox()).toEqual(restingBox);
  });

  await test.step("the week arrives, on the href the control was rendering", async () => {
    gate.release();
    await expect(range).toHaveText(thisWeekRange, { timeout: T });
    expect(urlPath()).toBe(backHref);
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    await expect(liveRegion).toHaveText("");
  });

  await test.step("the view toggle acknowledges too, and keeps its own semantics", async () => {
    await page.unrouteAll({ behavior: "wait" });
    const monthGate = await holdNavigation(
      page,
      (url) => url.pathname === "/calendar",
    );
    const month = page.getByTestId("calendar-view-month");
    const monthHref = await month.getAttribute("href");
    await month.click();

    await expect(tapAcknowledgement(month)).toBeVisible({ timeout: T });
    expect(monthGate.held()).toBeGreaterThan(0);
    await expect(month.locator('[role="status"]')).toHaveText("Loading view…");
    await expect(page.getByTestId("calendar-view-week")).toHaveAttribute(
      "aria-current",
      "page",
    );

    monthGate.release();
    await expect(month).toHaveAttribute("aria-current", "page", { timeout: T });
    expect(urlPath()).toBe(monthHref);
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
  });

  await test.step("Upcoming is a SEGMENT change, and is acknowledged the same way", async () => {
    await page.unrouteAll({ behavior: "wait" });
    const upcomingGate = await holdNavigation(
      page,
      (url) => url.pathname === "/calendar/upcoming",
      { holdPrefetch: true },
    );
    await page.goto("/calendar");
    const upcoming = page.getByTestId("calendar-upcoming");
    await expect(upcoming).toBeVisible({ timeout: T });
    const beforeUrl = page.url();

    await upcoming.click();
    await expect(tapAcknowledgement(upcoming)).toBeVisible({ timeout: T });
    expect(upcomingGate.held()).toBeGreaterThan(0);
    await expect(upcoming.locator('[role="status"]')).toHaveText(
      "Opening upcoming…",
    );
    expect(page.url()).toBe(beforeUrl);

    upcomingGate.release();
    await expect(
      page.getByRole("heading", { level: 1, name: "Upcoming" }),
    ).toBeVisible({ timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
  });
}

test.describe("UI-01C calendar toolbar — desktop", () => {
  test("every toolbar navigation acknowledges the tap, and moves no dates it should not", async ({
    page,
  }) => {
    await provesTheToolbarAcknowledges(page);
  });
});

test.describe("UI-01D Client Profile tabs — desktop", () => {
  test("a held tab change acknowledges the target without making it current", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const client = await seedE2eDashboardClient(seed, { label: "Tab Nav" });
    await loginAsOwner(page, seed);

    await page.goto(`/clients/${client.clientId}`);

    const tabRow = page.getByRole("navigation", {
      name: "Client profile sections",
    });
    const overview = tabRow.getByRole("button", { name: "Overview" });
    const sessions = tabRow.getByRole("button", { name: "Sessions" });
    const liveRegion = tabRow.locator(':scope > [role="status"]');

    await expect(overview).toBeVisible({ timeout: T });
    await expect(overview).toHaveAttribute("aria-current", "page");
    await expect(sessions).not.toHaveAttribute("aria-current", "page");
    await expect(liveRegion).toBeAttached();
    await expect(liveRegion).toHaveText("");

    const resting = await sessions.boundingBox();
    expect(resting).not.toBeNull();

    const gate = await holdNavigation(
      page,
      (url) => url.pathname === `/clients/${client.clientId}`,
    );

    await sessions.focus();
    await page.keyboard.press("Enter");

    await test.step("pending: the target is busy, the current tab is still current", async () => {
      await expect(sessions).toHaveAttribute("aria-busy", "true");
      expect(gate.held()).toBeGreaterThan(0);

      await expect(overview).toHaveAttribute("aria-current", "page");
      await expect(sessions).not.toHaveAttribute("aria-current", "page");

      await expect(sessions).toBeEnabled();
      await expect(overview).toBeEnabled();
      await expect(
        tabRow.locator("button[disabled]"),
      ).toHaveCount(0);

      await expect(sessions).toBeFocused();

      await expect(liveRegion).toHaveText("Opening Sessions…");

      await expect(sessions).toHaveAccessibleName(/Sessions/);
      expect(await sessions.boundingBox()).toEqual(resting);

      await expect(tabRow).toBeVisible();
      expect(new URL(page.url()).searchParams.get("tab")).toBeNull();
    });

    await test.step("commit: the target becomes current and pending clears", async () => {
      gate.release();
      await expect(sessions).toHaveAttribute("aria-current", "page", {
        timeout: T,
      });
      expect(new URL(page.url()).searchParams.get("tab")).toBe("sessions");
      await expect(overview).not.toHaveAttribute("aria-current", "page");
      await expect(tabRow.locator("[aria-busy]")).toHaveCount(0);
      await expect(liveRegion).toHaveText("");
    });

    await test.step("a second, unheld tab change leaves nothing behind", async () => {
      await page.unrouteAll({ behavior: "wait" });
      const personal = tabRow.getByRole("button", { name: "Notes", exact: true });
      await personal.click();
      await expect(personal).toHaveAttribute("aria-current", "page", {
        timeout: T,
      });
      await expect(tabRow.locator("[aria-busy]")).toHaveCount(0);
      await expect(liveRegion).toHaveText("");
    });
  });
});

async function provesTheTouchFloor(page: Page, control: Locator, label: string) {
  await expect(control).toBeVisible({ timeout: T });
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  expect(box, `${label}: no box`).not.toBeNull();

  expect(box!.width, `${label}: width`).toBeGreaterThanOrEqual(44);
  expect(box!.height, `${label}: height`).toBeGreaterThanOrEqual(44);

  const owns = async (x: number, y: number) =>
    control.evaluate(
      (el, [px, py]) => {
        const t = document.elementFromPoint(px as number, py as number);
        return t === el || el.contains(t);
      },
      [x, y] as const,
    );
  const { x, y, width, height } = box!;
  expect(await owns(x + width / 2, y + height / 2), `${label}: centre`).toBe(true);
  expect(await owns(x + 2, y + 2), `${label}: top-left`).toBe(true);
  expect(await owns(x + width - 2, y + height - 2), `${label}: bottom-right`).toBe(true);

  await control.focus();
  await expect(control).toBeFocused();
  await expect(control).toHaveAccessibleName(/\S/);
}

test.describe("UI-01E navigation touch floor — desktop", () => {
  test("the Client Profile back link meets 44x44 and owns its own hit area", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const client = await seedE2eDashboardClient(seed, { label: "Touch Floor" });
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${client.clientId}`);

    await provesTheTouchFloor(
      page,
      page.getByRole("link", { name: "← Clients" }),
      "back link",
    );

    await page.getByRole("link", { name: "← Clients" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Clients" }),
    ).toBeVisible({ timeout: T });
  });
});

test.describe("UI-01E navigation touch floor — 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the mobile Treatment Photos link meets 44x44 and still navigates", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const client = await seedE2eDashboardClient(seed, { label: "Touch Floor Mobile" });
    await loginAsOwner(page, seed);
    await page.goto(`/clients/${client.clientId}?tab=photos`);

    const photos = page.getByRole("link", { name: "Open treatment photos" });
    await provesTheTouchFloor(page, photos, "treatment photos");

    await photos.click();
    await expect(page).toHaveURL(
      new RegExp(`/clients/${client.clientId}/images$`),
      { timeout: T },
    );
  });
});

function shellAcknowledgement(page: Page): Locator {
  return page.locator("[data-nav-pending]");
}

async function activeElementIsNotBody(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return "NULL";
    if (el === document.body) return "BODY";
    return `${el.tagName}:${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? ""}`;
  });
}

test.describe("NAV-ACK-01 MobileMenu — 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the menu closes, and the acknowledgement stays on the trigger until the navigation lands", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const gate = await holdNavigation(
      page,
      (url) => url.pathname.startsWith("/records"),
      { holdPrefetch: true },
    );

    await page.goto("/dashboard");

    const trigger = page.getByRole("button", { name: "Open navigation menu" });
    await expect(trigger).toBeVisible({ timeout: T });

    const root = trigger.locator("..");
    const liveRegion = root.locator('[role="status"]');
    await expect(liveRegion).toBeAttached();
    await expect(liveRegion).toHaveText("");
    await expect(shellAcknowledgement(page)).toHaveCount(0);

    const resting = await trigger.boundingBox();
    expect(resting).not.toBeNull();

    await trigger.click();
    const panel = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(panel).toBeVisible();

    const records = panel.getByRole("link", { name: "Records" });
    await expect(records).toBeVisible();
    const historyBefore = await page.evaluate(() => window.history.length);
    await records.click();

    await expect(panel).toHaveCount(0);

    await expect(shellAcknowledgement(page)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);

    await expect(liveRegion).toHaveText("Opening Records…");

    expect(await activeElementIsNotBody(page)).not.toBe("BODY");

    expect(await trigger.boundingBox()).toEqual(resting);

    expect(new URL(page.url()).pathname).toBe("/dashboard");

    gate.release();

    await expect(
      page.getByRole("heading", { level: 1, name: /Record Keeping/i }),
    ).toBeVisible({ timeout: T });
    await expect(shellAcknowledgement(page)).toHaveCount(0);
    await expect(liveRegion).toHaveText("");

    expect(await page.evaluate(() => window.history.length)).toBe(
      historyBefore + 1,
    );
  });

  test("the current-page tap closes the menu and leaves nothing pending", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");

    const trigger = page.getByRole("button", { name: "Open navigation menu" });
    await expect(trigger).toBeVisible({ timeout: T });
    const liveRegion = trigger.locator("..").locator('[role="status"]');

    await trigger.click();
    const panel = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(panel).toBeVisible();

    await panel.getByRole("link", { name: "Dashboard" }).click();

    await expect(panel).toHaveCount(0);

    await expect(shellAcknowledgement(page)).toHaveCount(0, { timeout: T });
    await expect(liveRegion).toHaveText("");
    expect(new URL(page.url()).pathname).toBe("/dashboard");
    expect(await activeElementIsNotBody(page)).not.toBe("BODY");
  });
});

test.describe("NAV-ACK-01 GlobalSearch — 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("choosing a result closes the panel and keeps the acknowledgement on the trigger", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const client = await seedE2eDashboardClient(seed, { label: "Navack Mobile" });
    await loginAsOwner(page, seed);

    const gate = await holdNavigation(
      page,
      (url) => url.pathname.startsWith("/clients/"),
      { holdPrefetch: true },
    );

    await page.goto("/dashboard");

    const trigger = page.getByRole("button", { name: "Search Hone" });
    await expect(trigger).toBeVisible({ timeout: T });
    const liveRegion = trigger.locator("..").locator('[role="status"]');
    await expect(liveRegion).toBeAttached();
    await expect(liveRegion).toHaveText("");

    await trigger.click();
    const field = page.getByRole("searchbox", { name: "Search Hone" });
    await field.fill(client.name);

    const result = page.getByRole("link", { name: new RegExp(client.name) }).first();
    await expect(result).toBeVisible({ timeout: T });
    await result.click();

    await expect(field).toHaveCount(0);
    await expect(shellAcknowledgement(page)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    await expect(liveRegion).toHaveText(new RegExp(`^Opening .*${client.name}`));
    expect(await activeElementIsNotBody(page)).not.toBe("BODY");

    gate.release();
    await expect(
      page.getByRole("heading", { level: 1, name: client.name }),
    ).toBeVisible({ timeout: T });
    await expect(shellAcknowledgement(page)).toHaveCount(0);
    await expect(liveRegion).toHaveText("");
  });
});

test.describe("NAV-ACK-01 GlobalSearch — desktop", () => {
  test("the same lifecycle, with focus returned to the input and the panel not re-opened", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const client = await seedE2eDashboardClient(seed, { label: "Navack Desktop" });
    await loginAsOwner(page, seed);

    const gate = await holdNavigation(
      page,
      (url) => url.pathname.startsWith("/clients/"),
      { holdPrefetch: true },
    );

    await page.goto("/dashboard");

    const field = page.getByRole("searchbox", { name: "Search Hone" });
    await expect(field).toBeVisible({ timeout: T });
    const liveRegion = field.locator("..").locator('[role="status"]');
    await expect(liveRegion).toHaveText("");

    await field.click();
    await field.fill(client.name);

    const result = page.getByRole("link", { name: new RegExp(client.name) }).first();
    await expect(result).toBeVisible({ timeout: T });
    await result.click();

    await expect(result).toHaveCount(0);
    await expect(shellAcknowledgement(page)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    expect(await activeElementIsNotBody(page)).not.toBe("BODY");
    await expect(
      page.getByRole("link", { name: new RegExp(client.name) }),
    ).toHaveCount(0);

    gate.release();
    await expect(
      page.getByRole("heading", { level: 1, name: client.name }),
    ).toBeVisible({ timeout: T });
    await expect(shellAcknowledgement(page)).toHaveCount(0);
  });
});

test.describe("NAV-ACK-01 GlobalSearch anchor — desktop", () => {
  test("an anchor on the CURRENT page still moves, and fabricates no progress", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    await page.goto("/settings/booking");
    await expect(page).toHaveURL(/\/settings\/booking\/link$/, { timeout: T });

    const field = page.getByRole("searchbox", { name: "Search Hone" });
    await expect(field).toBeVisible({ timeout: T });
    await field.fill("buffer");

    const result = page
      .getByRole("link", { name: /Time between appointments/ })
      .first();
    await expect(result).toBeVisible({ timeout: T });
    await result.click();

    await expect(page).toHaveURL(/\/settings\/booking\/window$/, { timeout: T });

    await expect(field).toHaveValue("");

    await expect(shellAcknowledgement(page)).toHaveCount(0);

    const anchored = page.locator("#buffer");
    await expect(anchored).toBeVisible({ timeout: T });
    expect(
      await anchored.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.top <= window.innerHeight;
      }),
    ).toBe(true);
  });
});

function primaryNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Primary navigation" });
}

test.describe("NAV-ACK-02 primary navigation — desktop", () => {
  test("the Records tab acknowledges before the destination exists, and navigates once", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    let recordsRequests = 0;
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (
        url.pathname === "/records" &&
        req.headers()["next-router-prefetch"] !== "1"
      ) {
        recordsRequests += 1;
      }
    });

    const gate = await holdNavigation(page, (url) => url.pathname === "/records", {
      holdPrefetch: true,
    });

    await page.goto("/dashboard");

    const tab = page.getByTestId("nav-records");
    const dashboardHeading = page.getByRole("heading", {
      level: 1,
      name: "Dashboard",
    });
    const destination = page.getByRole("heading", {
      level: 1,
      name: "Record Keeping",
    });

    await expect(primaryNav(page)).toBeVisible({ timeout: T });
    await expect(tab).toBeVisible();
    await expect(dashboardHeading).toBeVisible();
    const dashboardUrl = page.url();

    const liveRegion = tab.locator('[role="status"]');
    await expect(liveRegion).toBeAttached();
    await expect(liveRegion).toHaveText("");
    await expect(tapAcknowledgement(tab)).toHaveCount(0);

    const resting = await tab.boundingBox();
    expect(resting).not.toBeNull();

    await tab.click();

    await test.step("acknowledged before the destination exists", async () => {
      await expect(tapAcknowledgement(tab)).toBeVisible({ timeout: T });
      expect(gate.held()).toBeGreaterThan(0);
      expect(gate.prefetchesHeld()).toBeGreaterThan(0);

      await expect(dashboardHeading).toBeVisible();
      await expect(destination).toHaveCount(0);

      await expect(liveRegion).toHaveText("Opening Records…");

      expect(await tab.boundingBox()).toEqual(resting);

      await expect(page.locator("[data-link-pending]")).toHaveCount(1);
      await expect(
        tapAcknowledgement(page.getByTestId("nav-dashboard")),
      ).toHaveCount(0);
      await expect(
        tapAcknowledgement(page.getByTestId("nav-wordmark")),
      ).toHaveCount(0);

      await expect(tab).toHaveAccessibleName(/Records/i);

      expect(page.url()).toBe(dashboardUrl);
    });

    await test.step("release -> it lands, and every mark clears", async () => {
      gate.release();
      await expect(destination).toBeVisible({ timeout: T });
      expect(new URL(page.url()).pathname).toBe("/records");
      await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    });

    await test.step("exactly one navigation was made", async () => {
      expect(recordsRequests).toBe(1);
    });
  });

  test("Enter on the focused tab is acknowledged, and still navigates once", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    let clientsRequests = 0;
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (
        url.pathname === "/clients" &&
        req.headers()["next-router-prefetch"] !== "1"
      ) {
        clientsRequests += 1;
      }
    });

    const gate = await holdNavigation(page, (url) => url.pathname === "/clients", {
      holdPrefetch: true,
    });

    await page.goto("/dashboard");
    const tab = page.getByTestId("nav-clients");
    await expect(tab).toBeVisible({ timeout: T });

    await tab.focus();
    await expect(tab).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(tapAcknowledgement(tab)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    expect(gate.prefetchesHeld()).toBeGreaterThan(0);
    await expect(
      page.getByRole("heading", { level: 1, name: "Clients" }),
    ).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe("/dashboard");
    await expect(tab.locator('[role="status"]')).toHaveText("Opening Clients…");
    await expect(tab).toBeFocused();

    gate.release();
    await expect(page).toHaveURL(/\/clients$/, { timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    expect(clientsRequests).toBe(1);
  });
});

test.describe("NAV-ACK-02 primary navigation — 390px compact shell", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the tab row is absent; the wordmark and the bell are what acknowledge", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const gate = await holdNavigation(
      page,
      (url) => url.pathname === "/notifications",
      { holdPrefetch: true },
    );

    await page.goto("/records");
    await expect(
      page.getByRole("heading", { level: 1, name: "Record Keeping" }),
    ).toBeVisible({ timeout: T });

    await test.step("the mode boundary is unchanged — the tab row does not render here", async () => {
      await expect(primaryNav(page)).toBeHidden();
    });

    const bell = page.locator('[data-testid="nav-notifications"]:visible');
    const icon = bell.locator("svg");
    await expect(bell).toHaveCount(1);
    await expect(bell).toBeVisible();

    const bellAtRest = await bell.boundingBox();
    const iconAtRest = await icon.boundingBox();
    expect(bellAtRest).not.toBeNull();
    expect(iconAtRest).not.toBeNull();
    expect(bellAtRest!.height).toBeGreaterThanOrEqual(44);
    expect(bellAtRest!.width).toBeGreaterThanOrEqual(44);

    await bell.click();

    await test.step("the bell dims, and neither it nor its icon moves", async () => {
      await expect(tapAcknowledgement(bell)).toBeVisible({ timeout: T });
      expect(gate.held()).toBeGreaterThan(0);
      expect(gate.prefetchesHeld()).toBeGreaterThan(0);
      await expect(
        page.getByRole("heading", { level: 1, name: "Notifications" }),
      ).toHaveCount(0);
      expect(new URL(page.url()).pathname).toBe("/records");

      await expect(icon).toBeVisible();
      expect(await bell.boundingBox()).toEqual(bellAtRest);
      expect(await icon.boundingBox()).toEqual(iconAtRest);

      await expect(bell.locator('[role="status"]')).toHaveText(
        "Opening Notifications…",
      );
      await expect(bell).toHaveAccessibleName(/Notifications/i);
    });

    await test.step("release -> it lands and clears", async () => {
      gate.release();
      await expect(page).toHaveURL(/\/notifications$/, { timeout: T });
      await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    });
  });

  test("the wordmark is the always-visible way home, and it acknowledges", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const gate = await holdNavigation(page, (url) => url.pathname === "/dashboard", {
      holdPrefetch: true,
    });

    await page.goto("/records");
    const wordmark = page.getByTestId("nav-wordmark");
    await expect(wordmark).toBeVisible({ timeout: T });
    const resting = await wordmark.boundingBox();

    await wordmark.click();

    await expect(tapAcknowledgement(wordmark)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    expect(gate.prefetchesHeld()).toBeGreaterThan(0);
    await expect(
      page.getByRole("heading", { level: 1, name: "Dashboard" }),
    ).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe("/records");
    await expect(wordmark.locator('[role="status"]')).toHaveText(
      "Opening Dashboard…",
    );
    expect(await wordmark.boundingBox()).toEqual(resting);
    await expect(wordmark).toHaveAccessibleName("Go to Dashboard");

    gate.release();
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
  });
});

test.describe("NAV-ACK-02 reduced motion — desktop", () => {
  test("the mark still appears when the rotation is removed", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });

    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    const gate = await holdNavigation(page, (url) => url.pathname === "/calendar", {
      holdPrefetch: true,
    });

    await page.goto("/dashboard");
    const tab = page.getByTestId("nav-calendar");
    await expect(tab).toBeVisible({ timeout: T });
    const resting = await tab.boundingBox();

    await tab.click();

    const mark = tapAcknowledgement(tab);
    await expect(mark).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    expect(gate.prefetchesHeld()).toBeGreaterThan(0);
    await expect(
      page.getByRole("heading", { level: 1, name: "Calendar" }),
    ).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe("/dashboard");
    await expect(tab.locator('[role="status"]')).toHaveText("Opening Calendar…");
    expect(await tab.boundingBox()).toEqual(resting);

    await expect
      .poll(() => mark.evaluate((el) => getComputedStyle(el).animationName))
      .toBe("none");
    const borders = await mark.evaluate((el) => {
      const s = getComputedStyle(el);
      return { top: s.borderTopColor, right: s.borderRightColor };
    });
    expect(borders.top).toBe(borders.right);

    gate.release();
    await expect(page).toHaveURL(/\/calendar$/, { timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
  });
});

test("Settings search shows pending feedback until the selected editor opens", async ({ page }) => {
  const seed = await seedE2eStudio();
  await loginAsOwner(page, seed);
  const gate = await holdNavigation(page, url => url.pathname === "/settings/availability", { holdPrefetch: true });
  const dialog = page.getByRole("dialog", { name: "Find a setting" });
  try {
    await page.goto("/settings");
    await page.getByRole("button", { name: "Find a setting" }).click();
    await dialog.getByRole("searchbox").fill("holiday hours");
    const result = dialog.locator('a[href="/settings/availability#special-hours"]');
    await result.click();
    await expect.poll(gate.held).toBeGreaterThan(0);
    await expect(tapAcknowledgement(result)).toBeVisible();
    await expect(result.getByRole("status")).toHaveText("Opening…");
  } finally {
    gate.release();
  }
  await expect(page).toHaveURL(/\/settings\/availability#special-hours$/);
  await expect(dialog).toBeHidden();
  await expect(page.locator("#special-hours")).toBeInViewport();
});
