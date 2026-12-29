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
import { showOverview } from "./helpers/overview";
import { openEveryVisit, visitRows } from "./helpers/today-row";

// PR #228: mobile/iPad UX stabilization smoke. Chloe's report: the
// authenticated app horizontally scrolled on her phone (the nav row
// was wider than the viewport) and the calendar created appointment
// drafts from ordinary touch scrolling. This spec pins the fixes:
// no page-wide horizontal overflow on the core practitioner pages at
// iPhone width, a compact mobile menu with every destination plus
// Sign out, and a calendar where touch gestures are inert and only
// the explicit per-day "+ Book" button opens the booking drawer.
//
// Touch simulation note: Playwright's touchscreen supports taps;
// continuous native scroll-flick gestures are approximated here by
// dispatching the same pointer-event sequences (pointerType "touch")
// the real gesture produces against the grid's handler element. The
// remaining native-gesture nuance is covered by the docs/12 manual
// mobile smoke.

test.describe.configure({ mode: "serial" });

// iPhone-12-class emulation, declared explicitly (the devices[]
// descriptors carry defaultBrowserType webkit, which this chromium-
// only lane does not install).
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

// PR #234: a sheet/panel must sit fully inside the viewport.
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

// V2-A.1: after a hash navigation the TARGET CONTROL must actually be on
// screen. Presence in the DOM is not the contract Global Search promises — a
// result that names one specific setting has to land the practitioner on that
// setting. This asserts real vertical intersection with the viewport, which is
// the part expectInsideViewport (horizontal only) cannot see.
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

// Synthetic pointer phase dispatch. Each phase runs in its own
// evaluate tick with a pause between, matching real input timing
// (the grid handlers carry drag state across React renders, so a
// single synchronous burst would not exercise them faithfully).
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
    seed = await seedE2eStudio(undefined, { booking: "legacy", chartingView: "current" });
    await bookAppointment(page, seed);
    clientId = (await getClientIdByEmail(seed.studioId, seed.clientEmail))!;
    expect(clientId).toBeTruthy();
  });

  await test.step("public client surfaces fit a phone (PR #234 sanity pass)", async () => {
    // Booking + its confirmation already ran in THIS viewport in the
    // step above; assert the confirmation state explicitly.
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
      // The authenticated shell must never leak onto public pages.
      await expect(
        page.getByRole("button", { name: "Open navigation menu" }),
        `${label}: no app menu`,
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Search Hone" }),
        `${label}: no app search`,
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /^Notifications/ }),
        `${label}: no app bell`,
      ).toHaveCount(0);
    }
  });

  await test.step("login at phone width", async () => {
    await loginAsOwner(page, seed);
  });

  await test.step("dashboard: no horizontal overflow + Today next action", async () => {
    await page.goto("/dashboard");
    await expectNoPageOverflow(page, "dashboard");
    await showOverview(page);
    await expect(page.getByText("Charted within 24h").first()).toBeVisible();
    await expectNoPageOverflow(page, "dashboard with the overview open");
    // PR #238: worklist first. The Today section renders ABOVE the
    // Practice Snapshot (its Charted-within-24h card is the marker).
    const todayBox = await page
      .getByRole("heading", { name: "Today", exact: true })
      .boundingBox();
    const snapshotBox = await page
      .getByText("Charted within 24h")
      .first()
      .boundingBox();
    expect(todayBox && snapshotBox && todayBox.y < snapshotBox.y).toBe(true);
    // The Daily Prep Brief list is RETIRED: it re-rendered every appointment a
    // second time. Its preparation facts now live once, inside the Today card,
    // which must still fit the phone and state the no-history case calmly.
    await expect(
      page.getByRole("heading", { name: "Daily prep brief" }),
    ).toHaveCount(0);
    const todaySection = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Today", exact: true }) });
    await openEveryVisit(visitRows(page));
    await expect(
      todaySection.getByText(/New client · No charted history yet/).first(),
    ).toBeVisible();
    // ONE relationship phrasing, not two.
    await expect(page.getByText(/No prior treatment history yet/)).toHaveCount(0);
    await expectNoPageOverflow(page, "dashboard with combined Today workflow");
    // PR #236: the booked appointment shows ONE obvious action. The
    // client is brand new (no history yet), so it reads Open client.
    const action = page.getByRole("link", { name: "Open client" }).first();
    await expect(action).toBeVisible();
    await expectInsideViewport(page, action, "today next action");
    await action.click();
    await page.waitForURL(new RegExp(`/clients/${clientId}`));
  });

  await test.step("header bell opens Notifications (with badge slot)", async () => {
    const bell = page.getByRole("button", { name: /^Notifications/ });
    await expect(bell).toBeVisible();
    await bell.click();
    await page.getByRole("dialog", { name: "Notifications" }).getByRole("link", { name: "View all notifications" }).click();
    await page.waitForURL(/\/notifications$/);
  });

  await test.step("mobile global search finds the client and navigates", async () => {
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Search Hone" }).click();
    const searchInput = page.getByRole("searchbox", { name: "Search Hone" });
    await expect(searchInput).toBeVisible();

    // PR #234: the sheet, its input, and Close are fully on-screen.
    await expectInsideViewport(page, searchInput, "search input");
    // PR #238: 16px input so iOS Safari does not auto-zoom the page
    // when the field gains focus (Chloe's retest: the site zoomed in
    // on tap and stayed zoomed).
    expect(
      await searchInput.evaluate((el) => getComputedStyle(el).fontSize),
    ).toBe("16px");
    const closeButton = page.getByRole("button", { name: "Close" });
    await expect(closeButton).toBeVisible();
    await expectInsideViewport(page, closeButton, "search close");
    await expectNoPageOverflow(page, "mobile search sheet");

    // Close button and Escape both dismiss; reopen for the search.
    await closeButton.click();
    await expect(searchInput).toHaveCount(0);
    await page.getByRole("button", { name: "Search Hone" }).click();
    await page.keyboard.press("Escape");
    await expect(searchInput).toHaveCount(0);
    await page.getByRole("button", { name: "Search Hone" }).click();

    await searchInput.fill(seed.clientName);
    // The client result is the one whose subtitle is the email
    // (appointment results share the client NAME as their title).
    const clientResult = page.getByRole("link", {
      name: new RegExp(seed.clientEmail),
    });
    await expect(clientResult.first()).toBeVisible({ timeout: 15_000 });
    await expectNoPageOverflow(page, "mobile search open");
    await clientResult.first().click();
    await page.waitForURL(new RegExp(`/clients/${clientId}`));
    // Panel closed itself on result tap.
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

    // A non-interactive text node well below the right-aligned
    // panel: a safe "outside" tap target that cannot navigate.
    // (The wordmark is no longer safe for this: PR #230 made it a
    // Dashboard link.)
    const outside = page.getByText("Charted within 24h").first();

    await menuButton.click();
    await expect(nav).toBeVisible();
    await outside.tap();
    await expect(nav).toHaveCount(0);
    await expect(page).toHaveURL(/dashboard/);

    // Reliably repeatable: open again, dismiss again, reopen works.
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
    // PR #234: the menu sheet is fully inside the viewport.
    await expectInsideViewport(page, nav, "menu sheet");
    // PR #231: profile/studio block at the top of the panel.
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
    // Notifications lives on the bell now, not in the menu.
    await expect(nav.getByRole("link", { name: "Notifications" })).toHaveCount(
      0,
    );

    // Tap Records: the menu must close itself and navigate.
    await nav.getByRole("link", { name: "Records" }).click();
    await page.waitForURL(/records/);
    await expect(nav).toHaveCount(0);

    // Again with Calendar.
    await menuButton.click();
    await nav.getByRole("link", { name: "Calendar" }).click();
    await page.waitForURL(/calendar/);
    await expect(nav).toHaveCount(0);

    // Tapping the CURRENT page's link must also close the menu.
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

    // PR #233: header actions are all reachable on a phone.
    await expect(page.getByRole("link", { name: "Edit" }).first()).toBeVisible();
    await expect(
      page.getByRole("link", { name: "+ Log session" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Book appointment", exact: true }),
    ).toHaveCount(0);

    // The approved profile design: one tab row at every width; on phones it
    // scrolls inside itself (never the page), and the selected tab is in view.
    const sectionTabs = page.getByRole("tablist", { name: "Client profile sections" });
    await expect(sectionTabs).toBeVisible();
    expect(await sectionTabs.getByRole("tab").allTextContents()).toEqual([
      "Overview",
      "Sessions",
      "Photos",
      "Health & Forms",
      "Messages",
      "Notes",
      // Owner-only; the seeded user here is the studio owner.
      "Billing",
    ]);
    await sectionTabs.getByRole("tab", { name: "Sessions", exact: true }).tap();
    await page.waitForURL(/tab=sessions/);
    await expect(sectionTabs.getByRole("tab", { name: "Sessions", exact: true })).toHaveAttribute("aria-selected", "true");
    await expectNoPageOverflow(page, "client detail sessions tab");
    const notesTab = sectionTabs.getByRole("tab", { name: "Notes", exact: true });
    await notesTab.scrollIntoViewIfNeeded();
    await notesTab.tap();
    await page.waitForURL(/tab=notes/);
    await expect(notesTab).toHaveAttribute("aria-selected", "true");
    await expectNoPageOverflow(page, "client detail notes tab");
    await page.goto(`/clients/${clientId}`);

    // Pinned notes card (first thing on Overview) fits the viewport.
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
    // Enter charting from the client page action.
    await page.goto(`/clients/${clientId}`);
    await page.getByRole("link", { name: "+ Log session" }).click();
    await page.getByRole("button", { name: /electrolysis/i }).click();
    // Wait for the CREATED session URL (a UUID), not /sessions/new.
    await page.waitForURL(/\/sessions\/[0-9a-f-]{36}/, { timeout: 20_000 });
    sessionPath = new URL(page.url()).pathname;
    await expectNoPageOverflow(page, "charting page");

    // Charting polish: the settings form no longer auto-opens — open the
    // compact CTA before reaching for the in-form controls.
    await page.getByTestId("add-settings-block-cta").click({ timeout: 20_000 });

    // Every charting control the workflow needs is reachable.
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
      [page.getByRole("button", { name: /^save block$/i }), "save"],
    ];
    for (const [locator, label] of controls) {
      await locator.scrollIntoViewIfNeeded();
      await expect(locator, `${label} reachable at 390px`).toBeVisible();
      await expectInsideViewport(page, locator, label);
    }

    // Chart for real: area, settings, lot, minutes, response, save.
    await page.getByRole("button", { name: "Chin", exact: true }).click();
    await page.getByRole("button", { name: "13.56 MHz" }).click();
    await page.getByPlaceholder("e.g. 460941").fill(`E2E-M-${seed.runId}`);
    await page
      .getByRole("spinbutton", { name: /minutes performed/i })
      .fill("10");
    await page.getByRole("button", { name: "Mild discomfort" }).click();
    await page.getByRole("button", { name: "+ Mild redness" }).click();
    await page.getByRole("button", { name: /^save block$/i }).click();
    await expect(page.getByText(`E2E-M-${seed.runId}`).first()).toBeVisible({
      timeout: 20_000,
    });

    // Next-visit note + aftercare mark, right on the charting page.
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

    // The Finish appointment workflow answers "how do I finish?": the four
    // visit-closing states in one place, and a clear exit to the client's
    // Sessions tab. (This walk-in session has no linked appointment, so the
    // completion/postcare steps say so rather than offering actions.)
    const finishHeading = page.getByRole("heading", { name: "Finish appointment" });
    await finishHeading.scrollIntoViewIfNeeded();
    await expect(finishHeading).toBeVisible();
    await expect(
      page.getByText(/Review the visit, complete the appointment/),
    ).toBeVisible();
    // Walk-in: no appointment is linked, so the completion/postcare controls
    // correctly say so instead of offering an action.
    await expect(page.getByTestId("finish-completion-status")).toHaveText(
      "No booked appointment linked",
    );
    const doneCharting = page.getByRole("button", { name: /^Finish chart$/ });
    await expect(doneCharting).toBeVisible();
    await expectInsideViewport(page, doneCharting, "done charting button");
    await expect(
      page.getByRole("link", { name: /Review appointment & billing/ }),
    ).toHaveCount(0);
    await doneCharting.tap();
    await page.waitForURL(/tab=sessions/);
    await expectNoPageOverflow(page, "client sessions after done charting");

    // The memory loop holds: Before Today surfaces the note, with
    // the PR #237 hierarchy (Remember today band first) fitting the
    // phone viewport.
    await page.goto(`/clients/${clientId}`);
    await expect(
      page.getByText("E2E mobile caution: check chin sensitivity").first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Remember for today").first()).toBeVisible();
    await expect(page.getByTestId("profile-treatment-intelligence")).toBeVisible();
    await expectNoPageOverflow(page, "client page Before Today");

    // PR #236: this charting entered from the CLIENT page (no
    // appointment context), so the session is unlinked and the Today
    // row's action flips from "Open client" to "Review Before Today"
    // (the client now has charted history). The linked-session
    // branches (View session / Continue charting) are covered by the
    // core spec, which charts with appointment context.
    await page.goto("/dashboard");
    await openEveryVisit(visitRows(page));
    await expect(
      page.getByRole("link", { name: "Review Before Today" }).first(),
    ).toBeVisible();
    await expectNoPageOverflow(page, "dashboard after charting");
  });

  await test.step("calendar: mobile day view loads as ONE day, no page-wide overflow", async () => {
    await page.goto("/calendar");
    // The mobile single-day timeline renders (its floating +, day controls, and
    // tap-to-book layer) — NOT the sideways-scrollable 7-day week grid.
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
    // The core win: one day, vertical only — no horizontal week-grid panning.
    await expectNoPageOverflow(page, "calendar mobile day view");
  });

  await test.step("calendar: floating + opens the Book/Block chooser; Book still creates nothing until submit", async () => {
    const before = (await getAppointmentsForClient(seed.studioId, clientId))
      .length;
    await page
      .getByRole("button", { name: "Add appointment or block time" })
      .click();
    // The + now opens a chooser (Book appointment / Block time), not the booking
    // drawer directly.
    await expect(CHOOSER(page)).toBeVisible({ timeout: 10_000 });
    await expect(
      CHOOSER(page).getByRole("button", { name: "Book appointment" }),
    ).toBeVisible();
    await expect(
      CHOOSER(page).getByRole("button", { name: "Block time" }),
    ).toBeVisible();
    // Book appointment -> the quick-book drawer; nothing created until submit.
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
    // The desktop block-create drawer is reused (no mobile-only model): a date
    // (prefilled with the selected day), start/end, optional reason, Save block.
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
    // THE COMPACT SHELL OWNS THIS WIDTH. The authenticated header switches at
    // `lg` (1024px), not `md`: once the owner's primary row gained a fifth item
    // it needed 830-913px on one line depending on the account name's length,
    // and this very assertion is what caught it (scrollWidth 830 vs clientWidth
    // 810). Pinning the MODE here, not only its consequence, means a future
    // move back to md fails on the shape of the header rather than on whatever
    // overflow it happens to produce that day.
    await expect(
      ipadPage.getByRole("navigation", { name: "Primary navigation" }),
      "iPad: the desktop primary row must not render below lg",
    ).toHaveCount(0);
    await expect(
      ipadPage.getByRole("button", { name: "Open navigation menu" }),
      "iPad: the compact Menu must be the navigation below lg",
    ).toBeVisible();
    await expectNoPageOverflow(ipadPage, "iPad calendar");
    // PR #235: the charting page fits iPad width too.
    await ipadPage.goto(sessionPath);
    // The standalone "Risks & aftercare" section folded into the Finish
    // appointment workflow, where the same stamp is one of the four states.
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
    }); // explicit desktop viewport, no touch
    const desktopPage = await desktop.newPage();
    await loginAsOwner(desktopPage, seed);

    // Primary nav is the four working surfaces; Settings moved into
    // the account dropdown (PR #231).
    const header = desktopPage.locator("header");
    for (const label of ["Dashboard", "Clients", "Calendar", "Records"]) {
      await expect(
        header.getByRole("link", { name: label, exact: true }),
      ).toBeVisible();
    }
    await expect(
      header.getByRole("link", { name: "Settings", exact: true }),
    ).toHaveCount(0);
    // ...and the OTHER half of the mode boundary: at 1280 the compact Menu is
    // gone. Asserted alongside the iPad pin above so both directions of the
    // switch are covered — a shell stuck in one mode fails one of the two.
    await expect(
      desktopPage.getByRole("button", { name: "Open navigation menu" }),
      "desktop: the compact Menu must not render at lg and above",
    ).toHaveCount(0);
    await expect(
      desktopPage.getByRole("button", { name: /^Notifications/ }),
    ).toBeVisible();

    // The figures at the foot of the overview are the plain text this step clicks to dismiss what is open.
    // Opened first, because the open search list lies over the button.
    await showOverview(desktopPage);

    // Global search: input visible, finds the client, page shortcut
    // works, Escape and outside click close the dropdown.
    const search = desktopPage.getByRole("searchbox", { name: "Search Hone" });
    await expect(search).toBeVisible();
    await search.fill(seed.clientName);
    const clientResult = desktopPage.getByRole("link", {
      name: new RegExp(seed.clientEmail),
    });
    await expect(clientResult.first()).toBeVisible({ timeout: 15_000 });
    await desktopPage.keyboard.press("Escape");
    await expect(clientResult).toHaveCount(0);
    // V2-A: a navigation result's subtitle is now the destination's own
    // description rather than the generic "Go to page".
    const gettingStarted = desktopPage.getByRole("link", {
      name: "Getting Started Setup and readiness checklist for your studio",
    });
    await search.fill("Getting");
    await expect(gettingStarted).toBeVisible({ timeout: 15_000 });
    await desktopPage.getByText("Charted within 24h").first().click();
    await expect(gettingStarted).toHaveCount(0);

    // V2-A: an individual SETTING is findable by terminology that appears
    // nowhere in the page title. This account is the studio owner, so the
    // owner-only availability surface is legitimately visible to it.
    await search.fill("hours");
    const availability = desktopPage.getByRole("link", {
      name: /^Availability Weekly hours/,
    });
    await expect(availability).toBeVisible({ timeout: 15_000 });
    await availability.click();
    await desktopPage.waitForURL(/\/settings\/availability/);
    await desktopPage.goto("/dashboard");

    // -----------------------------------------------------------------
    // V2-A.1 — THE REPORTED PRODUCTION FAILURE, in a real browser.
    //
    // Sam searched the exact visible setting name "booking horizon" and
    // Global Search returned nothing: V2-A registered the Booking PAGE and
    // three of its concepts, and Booking horizon was not one of them. The
    // unit suite proves the registry resolves it; only the browser can prove
    // the journey — found by name, clicked, and LANDED ON THE CONTROL.
    // -----------------------------------------------------------------
    await search.fill("booking horizon");
    const horizonResult = desktopPage.getByRole("link", {
      name: "Booking horizon Choose how far ahead clients can book online",
    });
    await expect(horizonResult).toBeVisible({ timeout: 15_000 });

    // ...and it is the PRECISE control, not the generic page row falling out
    // of a keyword brush. The Booking page entry must not answer this query.
    await expect(
      desktopPage.getByRole("link", {
        name: /^Booking Public booking page/,
      }),
    ).toHaveCount(0);

    await horizonResult.click();

    // Exact pathname AND hash. The hash is the whole point: without it the
    // practitioner lands at the top of an eight-control form.
    await desktopPage.waitForURL(
      (url) =>
        url.pathname === "/settings/booking/window",
    );

    // The real anchored control, on screen — not merely somewhere in the DOM.
    const horizonControl = desktopPage.locator("#booking-horizon");
    await expect(horizonControl).toBeVisible();
    await expect(horizonControl).toContainText("Booking horizon");
    await expectScrolledIntoView(
      desktopPage,
      horizonControl,
      "booking horizon control",
    );
    // The actual form field, not just its label wrapper.
    await expect(
      horizonControl.locator("select[name='public_booking_horizon_months']"),
    ).toBeVisible();

    // Existing contract: choosing a result closes the search panel.
    await expect(horizonResult).toHaveCount(0);

    // -----------------------------------------------------------------
    // Sibling control on the SAME page resolves to its OWN anchor. This is
    // what proves href dedupe cannot collapse two controls that share a page
    // — the failure mode that would silently make one of them unreachable.
    // -----------------------------------------------------------------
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
    // R2: the destination is the focused view itself, with no hash. The
    // control is still its own element on the page (#buffer above).
    expect(new URL(desktopPage.url()).hash).toBe("");

    await desktopPage.goto("/dashboard");
    await search.fill(seed.clientName);
    await expect(clientResult.first()).toBeVisible({ timeout: 15_000 });
    await clientResult.first().click();
    await desktopPage.waitForURL(new RegExp(`/clients/${clientId}`));
    await desktopPage.goto("/dashboard");

    // Account dropdown: opens, shows profile block + actions, closes
    // on outside click and on Escape.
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

    // Wordmark goes home on desktop too.
    await desktopPage.goto("/records");
    await desktopPage.getByRole("link", { name: "Go to Dashboard" }).click();
    await desktopPage.waitForURL(/dashboard/);

    await desktopPage.goto("/calendar");
    await syntheticDrag(desktopPage, "mouse");
    await expect(CHOOSER(desktopPage)).toBeVisible({ timeout: 10_000 });
    await desktop.close();
  });
});

// ===========================================================================
// MOBILE-UI-01 — the Dashboard appointment card's spatial integrity
// ===========================================================================
//
// WHY THE EXISTING COVERAGE IN THIS FILE COULD NOT SEE THIS
// ---------------------------------------------------------
// Everything above proves `scrollWidth <= clientWidth` — no page-wide
// horizontal overflow. That assertion was TRUE, at 375, 390 and 430, for the
// entire life of the defect this block pins. A layout can contain itself
// perfectly and still fall apart: the appointment card's action column was
// right-aligned (`items-end` / `justify-end`) inside a left-aligned card, and
// at phone width it wrapped onto its own line starting at the card's
// content-left — the TIME gutter. Right-aligning variable-width controls then
// put every control's LEFT edge at `rightEdge - itsOwnWidth`, so the two
// actions landed at x=107 and x=37 while the body and Before Today sat at 109.
// Three left edges, none of them wrong individually, all of them disagreeing.
//
// So these assertions are about AGREEMENT BETWEEN BOXES, which is the thing a
// containment check structurally cannot express.
//
// The time cell is the second, independent cause: `w-14` is 56px and the
// widest 12-hour label renders at 65px in the shipped font, so `7:00 AM` broke
// into two lines. That one is measured as a LINE-BOX COUNT rather than a
// height, because the cell is a flex item and stretches to its row.

const CARD_WIDTHS = [375, 390, 430] as const;

for (const width of CARD_WIDTHS) {
  test.describe(`MOBILE-UI-01 appointment card @ ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: true, isMobile: true });

    test("the due steps stand under the client's name, the other links use the full width, and all fit inside the appointment", async ({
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

      await openEveryVisit(visitRows(page));
      const m = await page.evaluate(() => {
        const rowBody = document.querySelector('[data-testid="today-row-body"]');
        if (!rowBody) return { error: "no today-row-body" } as const;
        const card = rowBody.closest<HTMLElement>('[id^="appointment-"]')!;
        const timeCell = rowBody.firstElementChild as HTMLElement;
        const textCol = rowBody.children[1] as HTMLElement;
        const dueSteps = card.querySelector<HTMLElement>('[data-testid="today-row-actions"]')!;
        const links = card.querySelector<HTMLElement>('[data-testid="today-rebook"]')!.parentElement!;
        const contentX = (el: HTMLElement) => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft);
        const rect = (el: Element | null) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1),
                   right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) };
        };
        // A Range reports one client rect per line box — the only honest way to
        // ask "did this text wrap?" for a flex item that stretches vertically.
        const timeRange = document.createRange();
        // The start label is the cell's first span; the end time is a deliberate second line beneath it.
        timeRange.selectNodeContents(timeCell.firstElementChild ?? timeCell);
        const actions = [dueSteps, links].flatMap((group) => [...group.querySelectorAll("a, button")].map((el) => ({ el, groupX: contentX(group) })));
        // The VISIBLE text edge, not the box edge. A borderless link with
        // horizontal padding has a box that aligns while its glyphs sit 12px
        // further in — which is exactly how this card looked wrong while a
        // box-only assertion passed. A Range reports the glyph run.
        const textLeft = (el: Element | null) => {
          if (!el) return null;
          const r = document.createRange();
          r.selectNodeContents(el);
          const rects = [...r.getClientRects()];
          return rects.length ? +Math.min(...rects.map((q) => q.left)).toFixed(1) : null;
        };
        return {
          bodyX: textCol.getBoundingClientRect().x,
          dueStepsX: contentX(dueSteps),
          linksX: contentX(links),
          timeX: timeCell.getBoundingClientRect().x,
          consultationInGroup: links.contains(document.querySelector('[data-testid="today-consultation-notes"]')),
          actions: actions.map(({ el, groupX }) => ({
            id: el.getAttribute("data-testid"),
            groupX,
            ...rect(el)!,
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

      // 1. No page overflow — the claim the old coverage already made, kept.
      expect(m.scrollW).toBeLessThanOrEqual(m.clientW);

      // 2. The complete time label stays on ONE line at every phone width.
      expect(m.timeLineBoxes).toBe(1);

      // The due steps align with the client name, or start at the card's edge when the card is too narrow for them beside the time.
      // The opened part has no time beside it, so its links start at the card's edge.
      // Each wrapped line can fit multiple controls.
      expect(m.dueStepsX).toBeCloseTo(width < 390 ? m.timeX : m.bodyX, 0);
      expect(m.linksX).toBeCloseTo(m.timeX, 0);
      expect(m.actions.map(a => a.id)).toEqual(expect.arrayContaining(["today-chart", "today-row-toggle", "today-rebook", "today-consultation-notes"]));
      for (const a of m.actions) {
        expect(a.x, `${a.id} left edge`).toBeGreaterThanOrEqual(a.groupX - 1);
      }
      expect(m.consultationInGroup).toBe(true);

      // 5. Actions stay inside the card.
      for (const a of m.actions) {
        expect(a.x, `${a.id} inside card left`).toBeGreaterThanOrEqual(m.card.x - 0.5);
        expect(a.right, `${a.id} inside card right`).toBeLessThanOrEqual(m.card.right + 0.5);
        expect(a.bottom, `${a.id} inside card bottom`).toBeLessThanOrEqual(m.card.bottom + 0.5);
      }

      // 6. No action overlaps another.
      for (let i = 0; i < m.actions.length; i++) {
        for (let j = i + 1; j < m.actions.length; j++) {
          const a = m.actions[i];
          const b = m.actions[j];
          const overlapX = Math.min(a.right, b.right) - Math.max(a.x, b.x);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
          expect(overlapX > 1 && overlapY > 1, `${a.id} overlaps ${b.id}`).toBe(false);
        }
      }

      // 7. UI-01D/UI-01E are not undone: the actions keep their touch floor.
      for (const a of m.actions) {
        expect(a.h, `${a.id} height`).toBeGreaterThanOrEqual(44);
      }

      // 8. The service/meta line is no longer cut off inside its own box.
      expect(m.serviceClipped).toBe(false);
    });
  });
}

// ===========================================================================
// MOBILE-UI-01 repair round 1 — the unbroken-token class
// ===========================================================================
//
// WHY THIS BLOCK EXISTS AND THE ONE ABOVE WAS NOT ENOUGH
// ------------------------------------------------------
// The block above proved the card's geometry with ORDINARY fixture text, and
// passed at all three widths while a real overflow shipped. Removing
// `truncate` from two lines restored their full text — which is the product
// contract — but `truncate` had also been supplying `overflow: hidden`, and
// nothing replaced it. An unbroken token then painted straight past the
// viewport: measured on the To-do detail at 390px, ink 720px wide, document
// scrollWidth 757 against a clientWidth of 390.
//
// So the class is FULL TEXT VISIBLE + NO EXPLICIT WRAP POLICY, and it is
// invisible to any fixture whose words happen to break. These fixtures do not
// break: they are single tokens of 200 and 500 characters, which is what a
// studio-named service or a pasted clinical note can look like.
//
// The caution line is included deliberately even though it already carried
// `break-words` and was never the offender — a proof that only covers the
// elements known to be broken cannot show the class is closed.

const HOSTILE_WIDTHS = [375, 390, 430] as const;

/** No element may paint outside the viewport, and none inside the card may leave it. */
async function provesNothingEscapes(page: Page, label: string) {
  const m = await page.evaluate(() => {
    const doc = document.documentElement;
    const escapees: string[] = [];
    // Ink, not boxes: an unbroken token overflows its box while the box itself
    // stays put, which is exactly how this defect hid from a box-only sweep.
    for (const el of document.querySelectorAll("span,p,div,a,h1,h2,h3")) {
      if (el.children.length) continue;
      if (getComputedStyle(el).overflowX === "hidden") continue; // deliberately clipped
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
      await openEveryVisit(visitRows(page));
      await provesNothingEscapes(page, "service name, opened visit");

      // The repair must not have re-broken the layout it was repairing.
      const geo = await page.evaluate(() => {
        const rowBody = document.querySelector('[data-testid="today-row-body"]');
        if (!rowBody) return null;
        const timeCell = rowBody.firstElementChild as HTMLElement;
        const textCol = rowBody.children[1] as HTMLElement;
        const rg = document.createRange();
        rg.selectNodeContents(timeCell.firstElementChild ?? timeCell);
        const visit = rowBody.closest<HTMLElement>('[id^="appointment-"]')!;
        const card = visit.getBoundingClientRect();
        const dueSteps = visit.querySelector<HTMLElement>('[data-testid="today-row-actions"]')!;
        const links = visit.querySelector<HTMLElement>('[data-testid="today-rebook"]')!.parentElement!;
        const contentX = (el: HTMLElement) => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft);
        const acts = [dueSteps, links].flatMap(group => [...group.querySelectorAll("a, button")].map(a => {
          const r = a.getBoundingClientRect();
          return { x: r.x, h: r.height, right: r.right, groupX: contentX(group) };
        }));
        return {
          timeLineBoxes: rg.getClientRects().length,
          bodyX: +textCol.getBoundingClientRect().x.toFixed(1),
          timeX: timeCell.getBoundingClientRect().x,
          acts,
          dueStepsX: contentX(dueSteps),
          cardRight: +card.right.toFixed(1),
        };
      });
      expect(geo).not.toBeNull();
      expect(geo!.timeLineBoxes, "time still one line").toBe(1);
      expect(geo!.dueStepsX, "due steps under the name, or at the card's edge on a narrow phone").toBeCloseTo(width < 390 ? geo!.timeX : geo!.bodyX, 0);
      expect(geo!.acts.length).toBeGreaterThanOrEqual(4);
      for (const a of geo!.acts) {
        expect(a.x, "action inside its group").toBeGreaterThanOrEqual(a.groupX - 1);
        expect(a.h, "44px floor preserved").toBeGreaterThanOrEqual(44);
        expect(a.right, "action still inside card").toBeLessThanOrEqual(geo!.cardRight + 0.5);
      }
    });

    test("a 500-char unbroken caution, and the To-do detail it drives, both wrap", async ({
      page,
    }) => {
      const seed = await seedE2eStudio();
      // One fixture, two members of the class: the caution renders on the card
      // AND reaches the To-do list as an item detail, which is where the
      // shipped overflow actually surfaced.
      await seedE2eDashboardMemoryClient(seed, {
        cautionNote: `Lot ${"C".repeat(500)}`,
      });
      await loginAsOwner(page, seed);
      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { level: 2, name: "Today", exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await provesNothingEscapes(page, "caution + to-do detail");
      await openEveryVisit(visitRows(page));
      await provesNothingEscapes(page, "caution + to-do detail, opened visit");

      // The caution keeps the break-word contract its own guard asserts.
      const caution = page.locator("span.whitespace-pre-wrap").filter({ hasText: "CCC" }).first();
      await expect(caution).toBeVisible({ timeout: 30_000 });
      expect(
        await caution.evaluate((n) => getComputedStyle(n).overflowWrap),
      ).toBe("break-word");
    });
  });
}
