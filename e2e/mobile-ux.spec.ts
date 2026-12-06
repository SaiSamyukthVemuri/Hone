import { test, expect, type Page } from "@playwright/test";
import {
  seedE2eStudio,
  seedE2eDashboardClient,
  seedE2eDashboardMemoryClient,
  seedE2eTodayAppointment,
  getClientIdByEmail,
  getAppointmentsForClient,
  getCancellationToken,
  getIntakeTokenForClient,
  type E2eSeed,
} from "./helpers/seed";
import { bookAppointment, loginAsOwner } from "./helpers/flows";

test.describe.configure({ mode: "serial" });

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 3,
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
});

let seed: E2eSeed;
let clientId: string;
let sessionPath: string;

async function expectInsideViewport(
  page: Page,
  locator: ReturnType<Page["locator"]>,
  label: string,
) {
  const box = (await locator.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x, `${label}: left edge on-screen`).toBeGreaterThanOrEqual(0);
  expect(
    box.x + box.width,
    `${label}: right edge on-screen`,
  ).toBeLessThanOrEqual(viewport.width + 0.5);
}

async function expectScrolledIntoView(
  page: Page,
  locator: ReturnType<Page["locator"]>,
  label: string,
) {
  const box = await locator.boundingBox();
  expect(box, `${label}: no bounding box — not rendered`).not.toBeNull();
  const viewport = page.viewportSize()!;
  expect(
    box!.y,
    `${label}: top is below the fold (y=${box!.y}, viewport height ${viewport.height}) — the hash did not scroll`,
  ).toBeLessThan(viewport.height);
  expect(
    box!.y + box!.height,
    `${label}: bottom is above the fold (y+h=${box!.y + box!.height}) — scrolled past`,
  ).toBeGreaterThan(0);
}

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

async function syntheticDrag(page: Page, pointerType: "touch" | "mouse") {
  const grid = page
    .getByRole("button", { name: /open quick-book draft/i })
    .first();
  for (const [phase, dy] of [
    ["pointerdown", 60],
    ["pointermove", 220],
    ["pointerup", 220],
  ] as const) {
    await grid.evaluate(
      (el, args) => {
        const rect = el.getBoundingClientRect();
        el.dispatchEvent(
          new PointerEvent(args.phase, {
            bubbles: true,
            cancelable: true,
            composed: true,
            pointerId: 71,
            pointerType: args.pointerType,
            button: 0,
            isPrimary: true,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + args.dy,
          }),
        );
      },
      { phase, dy, pointerType },
    );
    await page.waitForTimeout(80);
  }
}

const DRAWER = (page: Page) =>
  page.getByRole("dialog", { name: "New appointment" });
const CHOOSER = (page: Page) =>
  page.getByRole("dialog", { name: "Choose action for selected time" });
const BLOCK_DRAWER = (page: Page) =>
  page.getByRole("dialog", { name: "Block time" });

test("mobile: shell, core pages, calendar touch safety", async ({
  page,
  browser,
}) => {
  await test.step("seed + book one appointment at phone width", async () => {
    seed = await seedE2eStudio();
    await bookAppointment(page, seed);
    clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    expect(clientId).toBeTruthy();
  });

  await test.step("public client surfaces fit a phone (PR #234 sanity pass)", async () => {
    await expectNoPageOverflow(page, "booking confirmation");

    const appointments = await getAppointmentsForClient(seed.studioId, clientId);
    const token = await getCancellationToken(seed.studioId, appointments[0].id);
    expect(token).toBeTruthy();

    const publicPages: Array<[string, string]> = [
      [`/book/${seed.slug}`, "public booking"],
      [`/manage/${token}`, "manage appointment"],
      [`/cancel/${token}`, "cancel appointment"],
      [`/reschedule/${token}`, "reschedule appointment"],
      ["/cancel/not-a-real-token", "invalid token state"],
    ];
    const intakeToken = await getIntakeTokenForClient(
      seed.studioId,
      seed.clientEmail,
    );
    if (intakeToken) {
      publicPages.push([`/intake/${intakeToken}`, "intake form"]);
      publicPages.push(["/intake/thank-you", "intake thank-you"]);
    }
    for (const [path, label] of publicPages) {
      await page.goto(path);
      await expectNoPageOverflow(page, label);
      await expect(
        page.getByRole("button", { name: "Open navigation menu" }),
        `${label}: no app menu`,
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Search Hone" }),
        `${label}: no app search`,
      ).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: /^Notifications/ }),
        `${label}: no app bell`,
      ).toHaveCount(0);
    }
  });

  await test.step("login at phone width", async () => {
    await loginAsOwner(page, seed);
  });

  await test.step("dashboard: no horizontal overflow + Today next action", async () => {
    await page.goto("/dashboard");
    await expect(page.getByText("Charted within 24h").first()).toBeVisible();
    await expectNoPageOverflow(page, "dashboard");
    const todayBox = await page
      .getByRole("heading", { name: "Today", exact: true })
      .boundingBox();
    const snapshotBox = await page
      .getByText("Charted within 24h")
      .first()
      .boundingBox();
    expect(todayBox && snapshotBox && todayBox.y < snapshotBox.y).toBe(true);
    await expect(
      page.getByRole("heading", { name: "Daily prep brief" }),
    ).toHaveCount(0);
    const todaySection = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Today", exact: true }) });
    await expect(
      todaySection.getByText(/New client · No charted history yet/).first(),
    ).toBeVisible();
    await expect(page.getByText(/No prior treatment history yet/)).toHaveCount(0);
    await expectNoPageOverflow(page, "dashboard with combined Today workflow");
    const action = page.getByRole("link", { name: "Open client" }).first();
    await expect(action).toBeVisible();
    await expectInsideViewport(page, action, "today next action");
    await action.click();
    await page.waitForURL(new RegExp(`/clients/${clientId}`));
  });

  await test.step("header bell opens Notifications (with badge slot)", async () => {
    const bell = page.getByRole("link", { name: /^Notifications/ });
    await expect(bell).toBeVisible();
    await bell.click();
    await page.waitForURL(/notifications/);
  });

  await test.step("mobile global search finds the client and navigates", async () => {
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Search Hone" }).click();
    const searchInput = page.getByRole("searchbox", { name: "Search Hone" });
    await expect(searchInput).toBeVisible();

    await expectInsideViewport(page, searchInput, "search input");
    expect(
      await searchInput.evaluate((el) => getComputedStyle(el).fontSize),
    ).toBe("16px");
    const closeButton = page.getByRole("button", { name: "Close" });
    await expect(closeButton).toBeVisible();
    await expectInsideViewport(page, closeButton, "search close");
    await expectNoPageOverflow(page, "mobile search sheet");

    await closeButton.click();
    await expect(searchInput).toHaveCount(0);
    await page.getByRole("button", { name: "Search Hone" }).click();
    await page.keyboard.press("Escape");
    await expect(searchInput).toHaveCount(0);
    await page.getByRole("button", { name: "Search Hone" }).click();

    await searchInput.fill(seed.clientName);
    const clientResult = page.getByRole("link", {
      name: new RegExp(seed.clientEmail),
    });
    await expect(clientResult.first()).toBeVisible({ timeout: 15_000 });
    await expectNoPageOverflow(page, "mobile search open");
    await clientResult.first().click();
    await page.waitForURL(new RegExp(`/clients/${clientId}`));
    await expect(searchInput).toHaveCount(0);
  });

  await test.step("notifications: fits the viewport", async () => {
    await expectNoPageOverflow(page, "notifications");
  });

  await test.step("mobile menu: outside tap dismisses without navigating", async () => {
    await page.goto("/dashboard");
    const menuButton = page.getByRole("button", {
      name: "Open navigation menu",
    });
    const nav = page.getByRole("navigation", { name: "Mobile navigation" });

    const outside = page.getByText("Charted within 24h").first();

    await menuButton.click();
    await expect(nav).toBeVisible();
    await outside.tap();
    await expect(nav).toHaveCount(0);
    await expect(page).toHaveURL(/dashboard/);

    await menuButton.click();
    await expect(nav).toBeVisible();
    await outside.tap();
    await expect(nav).toHaveCount(0);
    await menuButton.click();
    await expect(nav).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(nav).toHaveCount(0);
  });

  await test.step("mobile menu: contents + auto-close on link tap", async () => {
    await page.goto("/dashboard");
    const menuButton = page.getByRole("button", {
      name: "Open navigation menu",
    });
    const nav = page.getByRole("navigation", { name: "Mobile navigation" });

    await menuButton.click();
    await expect(menuButton).toHaveAttribute("aria-expanded", "true");
    await expectInsideViewport(page, nav, "menu sheet");
    await expect(nav.getByText(seed.studioName)).toBeVisible();
    await expect(nav.getByText(/· Owner/)).toBeVisible();
    for (const label of [
      "Dashboard",
      "Clients",
      "Calendar",
      "Records",
      "Settings",
      "Getting Started",
    ]) {
      await expect(nav.getByRole("link", { name: label })).toBeVisible();
    }
    await expect(nav.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Notifications" })).toHaveCount(
      0,
    );

    await nav.getByRole("link", { name: "Records" }).click();
    await page.waitForURL(/records/);
    await expect(nav).toHaveCount(0);

    await menuButton.click();
    await nav.getByRole("link", { name: "Calendar" }).click();
    await page.waitForURL(/calendar/);
    await expect(nav).toHaveCount(0);

    await menuButton.click();
    await nav.getByRole("link", { name: "Calendar" }).click();
    await expect(nav).toHaveCount(0);
    await expect(page).toHaveURL(/calendar/);
  });

  await test.step("records: fits the viewport", async () => {
    await page.goto("/records");
    await expect(
      page.getByRole("heading", { name: "Record Keeping" }),
    ).toBeVisible();
    await expectNoPageOverflow(page, "records");
    await page.goto("/records?section=procedures");
    await expectNoPageOverflow(page, "records procedures");
  });

  await test.step("clients + client detail: fit the viewport with usable actions", async () => {
    await page.goto("/clients");
    await expectNoPageOverflow(page, "clients");
    await page.goto(`/clients/${clientId}`);
    await expect(page.getByText(seed.clientName).first()).toBeVisible();
    await expectNoPageOverflow(page, "client detail");

    await expect(page.getByRole("link", { name: "Edit" }).first()).toBeVisible();
    await expect(
      page.getByRole("link", { name: "+ Log session" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "+ Book appointment" }),
    ).toBeVisible();

    const sectionSelect = page
      .getByRole("navigation", { name: "Client profile sections" })
      .locator("select");
    await expect(sectionSelect).toBeVisible();
    const optionLabels = await sectionSelect
      .locator("option")
      .allTextContents();
    expect(optionLabels).toEqual([
      "Overview",
      "Sessions",
      "Treatment",
      "Photos",
      "Health & Forms",
      "Messages",
      "Notes",
      "Billing",
    ]);
    expect(
      await sectionSelect.evaluate((el) => getComputedStyle(el).fontSize),
    ).toBe("16px");
    await sectionSelect.selectOption("sessions");
    await page.waitForURL(/tab=sessions/);
    await expect(sectionSelect).toHaveValue("sessions");
    await expectNoPageOverflow(page, "client detail sessions tab");
    await sectionSelect.selectOption("notes");
    await page.waitForURL(/tab=notes/);
    await expect(sectionSelect).toHaveValue("notes");
    await expectNoPageOverflow(page, "client detail notes tab");
    await page.goto(`/clients/${clientId}`);

    await expect(page.getByText(/Pinned notes/i).first()).toBeVisible();
    await expectNoPageOverflow(page, "client detail pinned notes");
  });

  await test.step("wordmark navigates home from anywhere", async () => {
    const home = page.getByRole("link", { name: "Go to Dashboard" });
    await page.goto("/calendar");
    await expect(home).toBeVisible();
    await home.tap();
    await page.waitForURL(/dashboard/);
    await page.goto("/records");
    await home.tap();
    await page.waitForURL(/dashboard/);
    await expectNoPageOverflow(page, "dashboard via wordmark");
  });

  await test.step("mobile charting: comfortable and complete at 390px (PR #235)", async () => {
    await page.goto(`/clients/${clientId}`);
    await page.getByRole("link", { name: "+ Log session" }).click();
    await page.getByRole("button", { name: /electrolysis/i }).click();
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/, { timeout: 20_000 });
    sessionPath = new URL(page.url()).pathname;
    await expectNoPageOverflow(page, "charting page");

    await page.getByTestId("add-settings-block-cta").click({ timeout: 20_000 });

    const controls: Array<[ReturnType<typeof page.locator>, string]> = [
      [page.getByRole("button", { name: "Chin", exact: true }), "treatment area"],
      [page.getByRole("button", { name: "13.56 MHz" }), "machine frequency"],
      [page.getByPlaceholder("e.g. 460941"), "probe lot"],
      [page.getByRole("spinbutton", { name: /minutes performed/i }), "minutes"],
      [page.getByRole("button", { name: "Mild discomfort" }), "tolerance"],
      [page.getByRole("button", { name: "+ Mild redness" }), "reaction chip"],
      [
        page.getByPlaceholder(/start lower and check sensitivity/i),
        "next-visit note",
      ],
      [
        page.getByRole("button", { name: /procedure risks explained/i }),
        "aftercare mark",
      ],
      [page.getByRole("button", { name: /save settings block/i }), "save"],
    ];
    for (const [locator, label] of controls) {
      await locator.scrollIntoViewIfNeeded();
      await expect(locator, `${label} reachable at 390px`).toBeVisible();
      await expectInsideViewport(page, locator, label);
    }

    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await page.getByRole("button", { name: "13.56 MHz" }).click();
    await page.getByPlaceholder("e.g. 460941").fill(`E2E-M-${seed.runId}`);
    await page
      .getByRole("spinbutton", { name: /minutes performed/i })
      .fill("10");
    await page.getByRole("button", { name: "Mild discomfort" }).click();
    await page.getByRole("button", { name: "+ Mild redness" }).click();
    await page.getByRole("button", { name: /save settings block/i }).click();
    await expect(page.getByText(`E2E-M-${seed.runId}`).first()).toBeVisible({
      timeout: 20_000,
    });

    await page
      .getByPlaceholder(/start lower and check sensitivity/i)
      .fill("E2E mobile caution: check chin sensitivity");
    await page.getByRole("button", { name: /save note/i }).click();
    await expect(
      page.getByText("E2E mobile caution: check chin sensitivity").first(),
    ).toBeVisible({ timeout: 20_000 });
    await page
      .getByRole("button", { name: /procedure risks explained/i })
      .click();
    await expect(
      page.getByText(/✓ Risks explained and aftercare provided/).first(),
    ).toBeVisible({ timeout: 20_000 });
    await expectNoPageOverflow(page, "charting page after save");

    const finishHeading = page.getByRole("heading", { name: "Finish appointment" });
    await finishHeading.scrollIntoViewIfNeeded();
    await expect(finishHeading).toBeVisible();
    await expect(
      page.getByText(/Review the visit, complete the appointment/),
    ).toBeVisible();
    await expect(page.getByTestId("finish-completion-status")).toHaveText(
      "No booked appointment linked",
    );
    const doneCharting = page.getByRole("button", { name: /Done, back to client/ });
    await expect(doneCharting).toBeVisible();
    await expectInsideViewport(page, doneCharting, "done charting button");
    await expect(
      page.getByRole("link", { name: /Review appointment & billing/ }),
    ).toHaveCount(0);
    await doneCharting.tap();
    await page.waitForURL(/tab=sessions/);
    await expectNoPageOverflow(page, "client sessions after done charting");

    await page.goto(`/clients/${clientId}`);
    await expect(
      page.getByText("E2E mobile caution: check chin sensitivity").first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Remember today").first()).toBeVisible();
    await expect(
      page.getByText("Client response (last recorded)").first(),
    ).toBeVisible();
    await expectNoPageOverflow(page, "client page Before Today");

    await page.goto("/dashboard");
    await expect(
      page.getByRole("link", { name: "Review Before Today" }).first(),
    ).toBeVisible();
    await expectNoPageOverflow(page, "dashboard after charting");
  });

  await test.step("calendar: mobile day view loads as ONE day, no page-wide overflow", async () => {
    await page.goto("/calendar");
    await expect(
      page.getByRole("button", { name: "Add appointment or block time" }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("button", { name: "Previous day" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Next day" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Book on /i }).first(),
    ).toBeAttached();
    await expectNoPageOverflow(page, "calendar mobile day view");
  });

  await test.step("calendar: floating + opens the Book/Block chooser; Book still creates nothing until submit", async () => {
    const before = (await getAppointmentsForClient(seed.studioId, clientId))
      .length;
    await page
      .getByRole("button", { name: "Add appointment or block time" })
      .click();
    await expect(CHOOSER(page)).toBeVisible({ timeout: 10_000 });
    await expect(
      CHOOSER(page).getByRole("button", { name: "Book appointment" }),
    ).toBeVisible();
    await expect(
      CHOOSER(page).getByRole("button", { name: "Block time" }),
    ).toBeVisible();
    await CHOOSER(page).getByRole("button", { name: "Book appointment" }).click();
    await expect(DRAWER(page)).toBeVisible({ timeout: 10_000 });
    const after = (await getAppointmentsForClient(seed.studioId, clientId))
      .length;
    expect(after).toBe(before);
    await DRAWER(page).getByRole("button", { name: "Close", exact: true }).click();
    await expect(DRAWER(page)).toHaveCount(0);
  });

  await test.step("calendar: + -> Block time opens the reused block drawer prefilled with the selected day", async () => {
    await page
      .getByRole("button", { name: "Add appointment or block time" })
      .click();
    await expect(CHOOSER(page)).toBeVisible({ timeout: 10_000 });
    await CHOOSER(page).getByRole("button", { name: "Block time" }).click();
    await expect(BLOCK_DRAWER(page)).toBeVisible({ timeout: 10_000 });
    await expect(
      BLOCK_DRAWER(page).getByText(/^\d{4}-\d{2}-\d{2}$/),
    ).toBeVisible();
    await expect(
      BLOCK_DRAWER(page).getByRole("button", { name: "Save block" }),
    ).toBeVisible();
    await expectNoPageOverflow(page, "mobile block-time drawer");
    await BLOCK_DRAWER(page)
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(BLOCK_DRAWER(page)).toHaveCount(0);
  });

  await test.step("calendar: day navigation stays on one day with no page-wide overflow", async () => {
    await page.getByRole("button", { name: "Next day" }).click();
    await expectNoPageOverflow(page, "calendar next day");
    await page.getByRole("button", { name: "Previous day" }).click();
    await page.getByRole("button", { name: "Today" }).first().click();
    await expectNoPageOverflow(page, "calendar back to today");
  });

  await test.step("iPad: calendar fits and touch drag stays inert", async () => {
    const ipad = await browser.newContext({
      viewport: { width: 810, height: 1080 },
      hasTouch: true,
      deviceScaleFactor: 2,
    });
    const ipadPage = await ipad.newPage();
    await loginAsOwner(ipadPage, seed);
    await ipadPage.goto("/calendar");
    await expect(
      ipadPage.getByRole("button", { name: /open quick-book draft/i }).first(),
    ).toBeAttached();
    await expect(
      ipadPage.getByRole("navigation", { name: "Primary navigation" }),
      "iPad: the desktop primary row must not render below lg",
    ).toHaveCount(0);
    await expect(
      ipadPage.getByRole("button", { name: "Open navigation menu" }),
      "iPad: the compact Menu must be the navigation below lg",
    ).toBeVisible();
    await expectNoPageOverflow(ipadPage, "iPad calendar");
    await ipadPage.goto(sessionPath);
    await expect(
      ipadPage.getByRole("heading", { name: "Finish appointment" }),
    ).toBeVisible();
    await expect(ipadPage.getByTestId("finish-aftercare-status")).toBeVisible();
    await expectNoPageOverflow(ipadPage, "iPad charting page");
    await ipadPage.goto("/calendar");
    await syntheticDrag(ipadPage, "touch");
    await ipadPage.waitForTimeout(600);
    await expect(DRAWER(ipadPage)).toHaveCount(0);
    await expect(CHOOSER(ipadPage)).toHaveCount(0);
    await ipad.close();
  });

  await test.step("desktop: header nav, account dropdown, wordmark, drag-create", async () => {
    const desktop = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const desktopPage = await desktop.newPage();
    await loginAsOwner(desktopPage, seed);

    const header = desktopPage.locator("header");
    for (const label of ["Dashboard", "Clients", "Calendar", "Records"]) {
      await expect(
        header.getByRole("link", { name: label, exact: true }),
      ).toBeVisible();
    }
    await expect(
      header.getByRole("link", { name: "Settings", exact: true }),
    ).toHaveCount(0);
    await expect(
      desktopPage.getByRole("button", { name: "Open navigation menu" }),
      "desktop: the compact Menu must not render at lg and above",
    ).toHaveCount(0);
    await expect(
      desktopPage.getByRole("link", { name: /^Notifications/ }),
    ).toBeVisible();

    const search = desktopPage.getByRole("searchbox", { name: "Search Hone" });
    await expect(search).toBeVisible();
    await search.fill(seed.clientName);
    const clientResult = desktopPage.getByRole("link", {
      name: new RegExp(seed.clientEmail),
    });
    await expect(clientResult.first()).toBeVisible({ timeout: 15_000 });
    await desktopPage.keyboard.press("Escape");
    await expect(clientResult).toHaveCount(0);
    const gettingStarted = desktopPage.getByRole("link", {
      name: "Getting Started Setup and readiness checklist for your studio",
    });
    await search.fill("Getting");
    await expect(gettingStarted).toBeVisible({ timeout: 15_000 });
    await desktopPage.getByText("Charted within 24h").first().click();
    await expect(gettingStarted).toHaveCount(0);

    await search.fill("hours");
    const availability = desktopPage.getByRole("link", {
      name: /^Availability Weekly hours/,
    });
    await expect(availability).toBeVisible({ timeout: 15_000 });
    await availability.click();
    await desktopPage.waitForURL(/\/settings\/availability/);
    await desktopPage.goto("/dashboard");

    await search.fill("booking horizon");
    const horizonResult = desktopPage.getByRole("link", {
      name: "Booking horizon Choose how far ahead clients can book online",
    });
    await expect(horizonResult).toBeVisible({ timeout: 15_000 });

    await expect(
      desktopPage.getByRole("link", {
        name: /^Booking Public booking page/,
      }),
    ).toHaveCount(0);

    await horizonResult.click();

    await desktopPage.waitForURL(
      (url) =>
        url.pathname === "/settings/booking/window",
    );

    const horizonControl = desktopPage.locator("#booking-horizon");
    await expect(horizonControl).toBeVisible();
    await expect(horizonControl).toContainText("Booking horizon");
    await expectScrolledIntoView(
      desktopPage,
      horizonControl,
      "booking horizon control",
    );
    await expect(
      horizonControl.locator("select[name='public_booking_horizon_months']"),
    ).toBeVisible();

    await expect(horizonResult).toHaveCount(0);

    await desktopPage.goto("/dashboard");
    await search.fill("buffer");
    const bufferResult = desktopPage.getByRole("link", {
      name: "Time between appointments Buffer left between back-to-back appointments",
    });
    await expect(bufferResult).toBeVisible({ timeout: 15_000 });
    await bufferResult.click();
    await desktopPage.waitForURL(
      (url) => url.pathname === "/settings/booking/window",
    );
    const bufferControl = desktopPage.locator("#buffer");
    await expect(bufferControl).toBeVisible();
    await expect(bufferControl).toContainText("Time between appointments");
    await expectScrolledIntoView(desktopPage, bufferControl, "buffer control");
    expect(new URL(desktopPage.url()).hash).toBe("");

    await desktopPage.goto("/dashboard");
    await search.fill(seed.clientName);
    await expect(clientResult.first()).toBeVisible({ timeout: 15_000 });
    await clientResult.first().click();
    await desktopPage.waitForURL(new RegExp(`/clients/${clientId}`));
    await desktopPage.goto("/dashboard");

    const trigger = desktopPage.getByRole("button", {
      name: "Open account menu",
    });
    const accountNav = desktopPage.getByRole("navigation", {
      name: "Account menu",
    });
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(accountNav.getByText(seed.studioName)).toBeVisible();
    await expect(accountNav.getByText(/· Owner/)).toBeVisible();
    for (const label of ["Settings", "Getting Started"]) {
      await expect(accountNav.getByRole("link", { name: label })).toBeVisible();
    }
    await expect(
      accountNav.getByRole("button", { name: "Sign out" }),
    ).toBeVisible();
    await desktopPage.getByText("Charted within 24h").first().click();
    await expect(accountNav).toHaveCount(0);
    await trigger.click();
    await desktopPage.keyboard.press("Escape");
    await expect(accountNav).toHaveCount(0);

    await desktopPage.goto("/records");
    await desktopPage.getByRole("link", { name: "Go to Dashboard" }).click();
    await desktopPage.waitForURL(/dashboard/);

    await desktopPage.goto("/calendar");
    await syntheticDrag(desktopPage, "mouse");
    await expect(CHOOSER(desktopPage)).toBeVisible({ timeout: 10_000 });
    await desktop.close();
  });
});

const CARD_WIDTHS = [375, 390, 430] as const;

for (const width of CARD_WIDTHS) {
  test.describe(`MOBILE-UI-01 appointment card @ ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });

    test("the compact actions align with their groups and fit inside the appointment", async ({
      page,
    }) => {
      const seed = await seedE2eStudio();
      const client = await seedE2eDashboardClient(seed, { label: `Card ${width}` });
      await seedE2eTodayAppointment(seed, {
        clientId: client.clientId,
        startsMinutesFromNow: 90,
        endsMinutesFromNow: 135,
        withService: true,
      });
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { level: 2, name: "Today", exact: true }),
      ).toBeVisible({ timeout: 30_000 });

      const m = await page.evaluate(() => {
        const rowBody = document.querySelector('[data-testid="today-row-body"]');
        if (!rowBody) return { error: "no today-row-body" } as const;
        const card = rowBody.parentElement!;
        const timeCell = rowBody.firstElementChild as HTMLElement;
        const textCol = rowBody.children[1] as HTMLElement;
        const details = card.querySelector<HTMLElement>('[data-testid="today-row-details"]')!;
        const rebook = card.querySelector<HTMLElement>('[data-testid="today-rebook"]')!;
        const footer = rebook.parentElement!;
        const detailsX = details.getBoundingClientRect().x + parseFloat(getComputedStyle(details).paddingLeft);
        const rect = (el: Element | null) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1),
                   right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) };
        };
        const timeRange = document.createRange();
        timeRange.selectNodeContents(timeCell.firstElementChild ?? timeCell);
        const actions = [...footer.querySelectorAll("a, button")];
        const textLeft = (el: Element | null) => {
          if (!el) return null;
          const r = document.createRange();
          r.selectNodeContents(el);
          const rects = [...r.getClientRects()];
          return rects.length ? +Math.min(...rects.map((q) => q.left)).toFixed(1) : null;
        };
        return {
          bodyX: textCol.getBoundingClientRect().x,
          footerX: footer.getBoundingClientRect().x,
          detailsX,
          consultationInGroup: footer.contains(document.querySelector('[data-testid="today-consultation-notes"]')),
          actions: actions.map((a) => ({
            id: a.getAttribute("data-testid"),
            ...rect(a)!,
          })),
          card: rect(card)!,
          timeLineBoxes: timeRange.getClientRects().length,
          serviceClipped: (() => {
            const s = textCol.children[1] as HTMLElement | undefined;
            return s ? s.scrollWidth > s.clientWidth + 1 : null;
          })(),
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
        };
      });
      expect("error" in m ? m.error : null).toBeNull();
      if ("error" in m) return;

      expect(m.scrollW).toBeLessThanOrEqual(m.clientW);

      expect(m.timeLineBoxes).toBe(1);

      expect(m.footerX).toBeCloseTo(m.bodyX, 0);
      expect(m.actions.map(a => a.id)).toEqual(expect.arrayContaining(["today-rebook", "today-chart", "today-consultation-notes"]));
      for (const a of m.actions) {
        expect(a.x, `${a.id} left edge`).toBeGreaterThanOrEqual(m.footerX - 1);
      }
      expect(m.consultationInGroup).toBe(true);

      for (const a of m.actions) {
        expect(a.x, `${a.id} inside card left`).toBeGreaterThanOrEqual(m.card.x - 0.5);
        expect(a.right, `${a.id} inside card right`).toBeLessThanOrEqual(m.card.right + 0.5);
        expect(a.bottom, `${a.id} inside card bottom`).toBeLessThanOrEqual(m.card.bottom + 0.5);
      }

      for (let i = 0; i < m.actions.length; i++) {
        for (let j = i + 1; j < m.actions.length; j++) {
          const a = m.actions[i];
          const b = m.actions[j];
          const overlapX = Math.min(a.right, b.right) - Math.max(a.x, b.x);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
          expect(overlapX > 1 && overlapY > 1, `${a.id} overlaps ${b.id}`).toBe(false);
        }
      }

      for (const a of m.actions) {
        expect(a.h, `${a.id} height`).toBeGreaterThanOrEqual(44);
      }

      expect(m.serviceClipped).toBe(false);
    });
  });
}

const HOSTILE_WIDTHS = [375, 390, 430] as const;

async function provesNothingEscapes(page: Page, label: string) {
  const m = await page.evaluate(() => {
    const doc = document.documentElement;
    const escapees: string[] = [];
    for (const el of document.querySelectorAll("span,p,div,a,h1,h2,h3")) {
      if (el.children.length) continue;
      if (getComputedStyle(el).overflowX === "hidden") continue;
      const r = document.createRange();
      r.selectNodeContents(el);
      for (const q of r.getClientRects()) {
        if (q.right > doc.clientWidth + 1) {
          escapees.push(
            `${el.tagName.toLowerCase()}."${(el.className || "").toString().slice(0, 40)}" ink=${q.right.toFixed(0)}`,
          );
          break;
        }
      }
    }
    return { s: doc.scrollWidth, c: doc.clientWidth, escapees };
  });
  expect(m.escapees, `${label}: text painting past the viewport`).toEqual([]);
  expect(m.s, `${label}: document scrollWidth`).toBeLessThanOrEqual(m.c);
}

for (const width of HOSTILE_WIDTHS) {
  test.describe(`MOBILE-UI-01 hostile text @ ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });

    test("a 200-char unbroken service name wraps inside the card", async ({ page }) => {
      const seed = await seedE2eStudio();
      const client = await seedE2eDashboardClient(seed, { label: `Svc ${width}` });
      await seedE2eTodayAppointment(seed, {
        clientId: client.clientId,
        startsMinutesFromNow: 90,
        endsMinutesFromNow: 135,
        withService: true,
        serviceName: "S".repeat(200),
      });
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { level: 2, name: "Today", exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await provesNothingEscapes(page, "service name");

      const geo = await page.evaluate(() => {
        const rowBody = document.querySelector('[data-testid="today-row-body"]');
        if (!rowBody) return null;
        const timeCell = rowBody.firstElementChild as HTMLElement;
        const textCol = rowBody.children[1] as HTMLElement;
        const rg = document.createRange();
        rg.selectNodeContents(timeCell.firstElementChild ?? timeCell);
        const card = rowBody.parentElement!.getBoundingClientRect();
        const rebook = rowBody.parentElement!.querySelector<HTMLElement>('[data-testid="today-rebook"]')!;
        const footer = rebook.parentElement!;
        const acts = [...footer.querySelectorAll("a, button")].map(a => {
          const r = a.getBoundingClientRect();
          return { x: r.x, h: r.height, right: r.right };
        });
        return {
          timeLineBoxes: rg.getClientRects().length,
          bodyX: +textCol.getBoundingClientRect().x.toFixed(1),
          acts,
          footerX: footer.getBoundingClientRect().x,
          cardRight: +card.right.toFixed(1),
        };
      });
      expect(geo).not.toBeNull();
      expect(geo!.timeLineBoxes, "time still one line").toBe(1);
      expect(geo!.footerX, "action group aligned to body").toBeCloseTo(geo!.bodyX, 0);
      expect(geo!.acts.length).toBeGreaterThanOrEqual(3);
      for (const a of geo!.acts) {
        expect(a.x, "action inside its group").toBeGreaterThanOrEqual(geo!.footerX - 1);
        expect(a.h, "44px floor preserved").toBeGreaterThanOrEqual(44);
        expect(a.right, "action still inside card").toBeLessThanOrEqual(geo!.cardRight + 0.5);
      }
    });

    test("a 500-char unbroken caution, and the To-do detail it drives, both wrap", async ({
      page,
    }) => {
      const seed = await seedE2eStudio();
      await seedE2eDashboardMemoryClient(seed, {
        cautionNote: `Lot ${"C".repeat(500)}`,
      });
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { level: 2, name: "Today", exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await provesNothingEscapes(page, "caution + to-do detail");

      const caution = page.locator("span.whitespace-pre-wrap").filter({ hasText: "CCC" }).first();
      await expect(caution).toBeVisible({ timeout: 30_000 });
      expect(
        await caution.evaluate((n) => getComputedStyle(n).overflowWrap),
      ).toBe("break-word");
    });
  });
}
