import { timeFeedback } from "./helpers/interaction-timing";
import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  seedE2eClientWithPreviousAreas,
  seedE2eDashboardClient,
  seedE2eStudio,
  seedE2eTodayAppointment,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { openEveryVisit, visitRows } from "./helpers/today-row";

// UI-01 — the perceived-speed floor, on the navigation nothing else can cover.
//
// The claim under test is about WHAT CHLOE SEES BETWEEN THE TAP AND THE PAGE,
// and nothing else. It is not a backend-speed claim: nothing here measures how
// long the server takes, and the only reason anything is slow in this file is
// that the TEST holds the response.
//
// WHY THE DAY NAVIGATION SPECIFICALLY
// -----------------------------------
// The obvious mechanism for "acknowledge a tap" in the App Router is a route
// `loading.tsx`. It cannot serve this surface: `/dashboard?day=A` ->
// `?day=B` changes only the query, so the SEGMENT is unchanged, React reuses
// the tree, and no route fallback ever renders. The page sits there — complete,
// stale and fully interactive — for as long as the server takes to re-run the
// heaviest briefing in the app. Only the control the finger is on can speak,
// which is exactly what PendingLink does.
//
// (A route-level boundary was built for the other half of this and withdrawn:
// placed above a segment reached by query-only navigation, it stalls that
// navigation outright. See the PR for the reproduction. PendingLink is not
// affected — it adds no Suspense boundary and no click handler, and every
// pre-existing dashboard-day-navigation test passes with it in place.)
//
// WHY THE DELAY LIVES IN THE TEST
// -------------------------------
// A pending state is only observable while something is pending, and a local
// stack answers fast enough that the window is a coin flip. The honest way to
// widen it is from outside the product: Playwright holds the RSC response at
// the network boundary, so the application code under test is byte-for-byte
// what production runs — no sleep, no test-only branch, no seam that exists
// only for this file.
//
// Every test asserts the ORDER, which is the whole product contract:
// acknowledgement is on screen BEFORE the destination exists, the destination
// then arrives, and the acknowledgement is gone. The last of those catches a
// mechanism that leaves stuck pending UI, so a normal-speed control runs too.

const T = 30_000;

/**
 * Hold every real RSC navigation whose URL matches, until released.
 *
 * Prefetches are deliberately NOT held. Next tags every RSC fetch `RSC: 1` and
 * additionally tags speculative ones `Next-Router-Prefetch: 1`; holding those
 * would stall work the user never asked for and would prove nothing about a
 * tap.
 *
 * `held()` is the anti-vacuity check: if the gate never intercepted anything,
 * the navigation was served from cache and every "pending appeared" assertion
 * below would be describing a window that was never opened.
 */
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
        // SEGMENT CHANGES ONLY. Next AUTO-prefetches a <Link> when it enters
        // the viewport, and for a different pathname that prefetch can satisfy
        // the whole navigation — the click then issues NO request and there is
        // nothing to hold. A proof built on that window would be describing a
        // coincidence. So the speculative fetch has to be neutralised, and
        // there are two ways to do it. Query-only navigation needs neither: the
        // destination is the same pathname we are already on.
        //
        // ABORT leaves the router cache empty and, for the /clients/ segment
        // below, the tap then makes the cold request this gate holds.
        if (opts.blockPrefetch) {
          prefetchesBlocked += 1;
          await route.abort();
          return;
        }
        // HOLD does the same thing without failing anything, and it is what
        // UI-01C's destinations require. MEASURED on /calendar/<id>: with the
        // prefetch aborted, the tap did not make a client navigation at all —
        // two aborted prefetches, then a plain DOCUMENT request carrying no
        // `RSC` header, i.e. a full page load. There is no client transition in
        // that sequence, so there is nothing for any pending presentation to
        // report, and a test built on it would be asserting against a fallback
        // production never takes. Holding the speculative request keeps the
        // cache just as empty while leaving every request successful, so the
        // tap performs the ordinary soft navigation this file exists to observe.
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
    /**
     * Let the held request through. Deliberately does NOT unroute: with the
     * gate open the handler is a pass-through, and removing interception in
     * the same call put a Playwright teardown between the released request and
     * its response, which stalls the navigation for reasons that have nothing
     * to do with the product.
     */
    release() {
      open();
    },
  };
}

/** The mark PendingLink paints on the control the finger is on. */
function tapAcknowledgement(control: Locator): Locator {
  return control.locator("[data-link-pending]");
}

async function seedTodayVisit(seed: E2eSeed, label: string) {
  const client = await seedE2eDashboardClient(seed, { label });
  const { appointmentId } = await seedE2eTodayAppointment(seed, {
    clientId: client.clientId,
    // Local morning + 90 minutes is still today in the seeded studio's
    // timezone, which is the same assumption dashboard-day-navigation makes.
    startsMinutesFromNow: 90,
    endsMinutesFromNow: 135,
    withService: true,
  });
  return { ...client, appointmentId };
}

/**
 * The shared body of the desktop and 390px runs.
 *
 * Both viewports must prove the SAME contract — a phone is where a dead-feeling
 * tap is least forgivable, and it is also where the day nav is most used — so
 * the assertions live in one place and the viewport is the only variable.
 */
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

  // Step off Today at FULL SPEED first. This is the normal-speed control —
  // nothing is held, so a mechanism that leaves pending UI behind fails right
  // here — and it is also what turns the Today segment into a link: on Today it
  // is deliberately inert, so it marks where you are without moving the arrows
  // under the thumb.
  await page.getByTestId("dashboard-next-day").click();
  await expect(tomorrow).toBeVisible({ timeout: T });
  await expect(page.locator("[data-link-pending]")).toHaveCount(0);

  // `dashboard-today` is the only day-nav control with NO aria-label, so its
  // accessible name IS its visible label. That makes it the one control here
  // that can prove the label was FADED and not REMOVED: `visibility:hidden`
  // would drop it from the accessibility tree and collapse the name to
  // "Loading day…", and an aria-labelled control would mask exactly that bug.
  const todayLink = page.getByTestId("dashboard-today");
  await expect(todayLink).toBeVisible();

  // The live region must already EXIST, and be empty, before anything is
  // pending. A polite region inserted already containing its message is not
  // reliably announced, so a conditionally-rendered one leaves the pending
  // state silent for screen-reader users — who get no other signal, since the
  // mark is aria-hidden and the label change is purely visual.
  const liveRegion = todayLink.locator('[role="status"]');
  await expect(liveRegion).toBeAttached();
  await expect(liveRegion).toHaveText("");

  // On a phone the day buttons can start below the first screen, and a click scrolls to them. Scroll first, so only the
  // control itself moving can change the box.
  await todayLink.scrollIntoViewIfNeeded();
  const resting = await todayLink.boundingBox();
  expect(resting).not.toBeNull();
  // The 44px interaction floor is a property of the RESTING control.
  expect(resting!.height).toBeGreaterThanOrEqual(44);

  const gate = await holdNavigation(
    page,
    (url) => url.pathname === "/dashboard",
  );
  await todayLink.click();

  await test.step("the segment the thumb is on says the day is loading", async () => {
    await expect(tapAcknowledgement(todayLink)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);

    // Still the old day. The acknowledgement is about the REQUEST; it makes no
    // claim about which day is on screen, and the heading proves the page has
    // not moved.
    await expect(tomorrow).toBeVisible();

    // The SAME region that was already mounted now carries the message — it
    // was not created for the occasion.
    await expect(liveRegion).toHaveText("Loading day…");

    // The words that say WHERE the control goes survive the pending state.
    await expect(todayLink).toHaveAccessibleName(/Today/);

    // And it must not move under the finger: the mark is positioned, the label
    // only fades. The day nav is a segmented control whose arrows are
    // deliberately kept still between days; a pending state that resized it
    // would undo that.
    expect(await todayLink.boundingBox()).toEqual(resting);

    if (opts.whilePending) await opts.whilePending(page);
  });

  await test.step("the day arrives and the control returns to rest", async () => {
    gate.release();
    await expect(today).toBeVisible({ timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    // The region stays mounted and goes quiet, ready for the next tap.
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

/**
 * UI-01B — SEGMENT-CHANGING navigation (Dashboard -> Client Profile).
 *
 * Different mechanism from the day nav above, same primitive. A segment change
 * has no route boundary in this app (there are zero loading.tsx files, and one
 * cannot be added: above a query-navigated segment it stalls that navigation —
 * see PR #624). So React keeps the OLD page mounted until the destination
 * commits, which is precisely why the tapped control is still there to speak.
 *
 * Cases: (A) an ordinary navigation completes and leaves nothing behind,
 * (B) a held response shows pending BEFORE the destination. (C) is the negative
 * control, run by bypassing the presentation.
 *
 * There is no separate warm-cache case: on this route a tap always performs a
 * real navigation, for the reasons recorded at case A.
 */
async function provesSegmentChangeIsAcknowledged(page: Page) {
  const seed = await seedE2eStudio();
  const client = await seedTodayVisit(seed, "Segment Change");
  await loginAsOwner(page, seed);

  // Installed BEFORE the dashboard renders so the destination is never
  // prefetched and the click must issue a cold request we hold.
  const gate = await holdNavigation(
    page,
    (url) => url.pathname.startsWith("/clients/"),
    { blockPrefetch: true },
  );

  await page.goto("/dashboard");

  const cta = page.getByTestId("today-consultation-notes").first();
  const dashboardHeading = page.getByRole("heading", { level: 1, name: "Dashboard" });
  const destination = page.getByRole("heading", { level: 1, name: client.name });

  await openEveryVisit(visitRows(page));
  await expect(cta).toBeVisible({ timeout: T });
  await expect(dashboardHeading).toBeVisible();
  const dashboardUrl = page.url();

  // Each destination has its own acknowledgement.
  const liveRegion = cta.locator('[role="status"]');
  await expect(liveRegion).toBeAttached();
  await expect(liveRegion).toHaveText("");
  await expect(cta).toHaveAccessibleName("Notes");

  // On a phone the taller dashboard row can leave this control partly below the fold, and Playwright scrolls a partly hidden
  // control into view before it clicks, which reads as the control moving. Bring it fully into view first so the box measured
  // at rest is the box the tap is made on.
  await cta.scrollIntoViewIfNeeded();
  const resting = await cta.boundingBox();
  expect(resting).not.toBeNull();
  // #2006: dashboard visit actions are 44px on a touch (coarse) pointer and 32px on a precise pointer; this
  // viewport-only context has a fine pointer, so it measures the precise-pointer floor.
  const finePointer = await page.evaluate(() => matchMedia("(pointer: fine)").matches);
  expect(resting!.height).toBeGreaterThanOrEqual(finePointer ? 32 : 44);

  await cta.click();

  await test.step("B: the tap is acknowledged before the destination exists", async () => {
    await expect(tapAcknowledgement(cta)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    expect(gate.prefetchesBlocked()).toBeGreaterThan(0);

    // The old Dashboard is still mounted — this is what a segment change does
    // WITHOUT a route boundary, and what makes the control available to speak.
    await expect(dashboardHeading).toBeVisible();
    await expect(cta).toBeVisible();

    // The destination does not exist yet.
    await expect(destination).toHaveCount(0);

    // The request is described, never an outcome.
    await expect(liveRegion).toHaveText("Opening client…");

    // Chromium exposes the same link name while the live region announces the pending request.
    await expect(cta).toHaveAccessibleName("Notes");
    expect(await cta.boundingBox()).toEqual(resting);

    // The transition has not committed, so the URL has not moved.
    expect(page.url()).toBe(dashboardUrl);
  });

  await test.step("B: release -> destination renders, pending clears globally", async () => {
    gate.release();
    await expect(destination).toBeVisible({ timeout: T });
    const landed = new URL(page.url());
    expect(landed.pathname).toBe(`/clients/${client.clientId}`);
    // The requested tab is preserved — the acknowledgement changed no semantics.
    // The consultation CTA links straight to ?tab=notes.
    expect(landed.searchParams.get("tab")).toBe("notes");
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    await expect(liveRegion).toHaveCount(0);
  });

  await test.step("A: an ordinary navigation completes and leaves nothing behind", async () => {
    // Nothing held, nothing blocked — the everyday path.
    //
    // There is deliberately NO separate "warm cache serves this instantly" case
    // here, because on this route that scenario does not occur. Measured:
    //
    //   - the consultation CTA never produces its own `?tab=consultation`
    //     prefetch request. Prefetching for these client destinations is keyed
    //     by PATHNAME, so the neighbouring row action pointing at
    //     /clients/<id> already covers it;
    //   - and that pathname-level prefetch does not remove the click's real RSC
    //     navigation — the tap still fetches.
    //
    // So every tap here performs a genuine navigation, and whether the mark is
    // on screen long enough to notice is timing rather than contract. This step
    // therefore fixes NO minimum pending-display duration and asserts none. It
    // asserts only what must always hold: the destination arrives, and nothing
    // pending is left behind.
    await page.unrouteAll({ behavior: "wait" });
    await page.goto("/dashboard");

    const cta2 = page.getByTestId("today-consultation-notes").first();
    await openEveryVisit(visitRows(page));
    await expect(cta2).toBeVisible({ timeout: T });
    await cta2.click();

    await expect(
      page.getByRole("heading", { level: 1, name: client.name }),
    ).toBeVisible({ timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    // "Nothing is announcing", not "no region exists".
    //
    // The destination is the Client Profile, and since UI-01D its tab bar
    // mounts a live region AT ALL TIMES — a polite region has to exist before
    // its text changes, or the message it is inserted holding is not reliably
    // announced. So an empty `[role="status"]` on this page is correct, and a
    // count of zero would now be asserting the opposite of the contract.
    // `:not(:empty)` keeps the original claim intact and makes it stricter: a
    // stale "Opening…" left behind by any mechanism still fails here.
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

test.describe("UI-01 perceived speed: 820px", () => {
  test.use({ viewport: { width: 820, height: 1180 } });
  test("the same acknowledgement on an iPad, with the day buttons holding still", async ({ page }) => {
    await provesTheTappedControlAcknowledges(page);
  });
});

test.describe("UI-01 perceived speed — 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the same acknowledgement appears on a phone, without pushing the page sideways", async ({
    page,
  }) => {
    await provesTheTappedControlAcknowledges(page, {
      whilePending: async (p) => {
        // A pending mark is an element added to a control that was already
        // sized to fit, which is one way a loading state ships a horizontal
        // scrollbar the resting page never had.
        const doc = await p.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        }));
        expect(doc.scrollWidth).toBeLessThanOrEqual(doc.clientWidth);
      },
    });
  });
});

// ===========================================================================
// UI-01C — the two surfaces UI-01A/B deliberately left behind
// ===========================================================================
//
// Both were known and both were postponed for a stated reason, not overlooked:
//
//   * THE APPOINTMENT ROW BODY (Dashboard -> /calendar/<id>) could not use the
//     shipped label form, because the row body is itself a flex container over
//     a fixed time cell and a `min-w-0 flex-1` text column, and that form wraps
//     children in one span — which would collapse both into a single track. It
//     now uses the CONTAINER form, whose entire claim is that it changes no
//     layout at all. That claim is what the geometry step below measures.
//
//   * THE CALENDAR TOOLBAR is the same family as the dashboard day nav: five
//     of its six controls change only the query on a pathname the practitioner
//     is already on, so no route boundary can render for them either.
//
// Same primitive, same `data-link-pending` hook, same live region. There is one
// pending-navigation mechanism in this app and these two surfaces joined it.

/**
 * The row body's own box, and the boxes of its IN-FLOW children.
 *
 * STRUCTURAL, not pixel-matched. A screenshot comparison of a clinical row
 * would fail on the scrim itself — which is the point of the feature — and
 * would say nothing about WHY. This reads the layout the browser actually
 * computed:
 *
 *   * `inFlowCount` is the direct test of the collapse the container form
 *     exists to avoid. Two children means the time cell and the text column
 *     are still two flex items; one would mean something wrapped them, and
 *     three would mean the acknowledgement became a track of its own.
 *   * child offsets are measured RELATIVE to the anchor, so page scroll cannot
 *     perturb the comparison — only real layout movement can.
 */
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
    // Absolutely positioned children are not flex items and do not participate
    // in flex layout, which is exactly why the scrim and the live region may
    // live inside this anchor. Filtering on the COMPUTED position asserts that
    // property against the browser rather than against a class name.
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

/**
 * The shared body of the desktop and 390px row-body runs.
 *
 * A phone is where this matters most: the row body is the largest touch target
 * on the Dashboard and the one a practitioner reaches for while a client is in
 * front of her.
 */
async function provesTheRowBodyAcknowledges(
  page: Page,
  opts: { whilePending?: (page: Page) => Promise<void> } = {},
) {
  const seed = await seedE2eStudio();
  const client = await seedTodayVisit(seed, "Row Body");
  await loginAsOwner(page, seed);

  const appointmentPath = `/calendar/${client.appointmentId}`;

  // Installed BEFORE the dashboard renders, so the appointment detail is never
  // prefetched and the tap must issue a cold request this test controls.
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

  // Each destination has its own acknowledgement.
  const appointmentLink = row.getByTestId("today-row-appointment-link");
  const liveRegion = appointmentLink.locator('[role="status"]');
  await expect(liveRegion).toBeAttached();
  await expect(liveRegion).toHaveText("");

  const resting = await rowBodyGeometry(row);
  // Time and visit summary keep their two tracks while either sibling link is active.
  expect(resting.display).toBe("flex");
  expect(resting.inFlowCount).toBe(2);

  await appointmentLink.click({ position: { x: 6, y: 6 } });

  await test.step("the row the finger is on acknowledges, before the appointment exists", async () => {
    await expect(tapAcknowledgement(row)).toBeVisible({ timeout: T });
    // Anti-vacuity: this destination really is in flight and this test really is
    // the thing holding it. Without that, "pending appeared" would be a claim
    // about a window that was never opened.
    expect(gate.held()).toBeGreaterThan(0);
    // A visit of the day is never fetched ahead, so a second press can ask the server again.
    expect(gate.prefetchesHeld()).toBe(0);

    // The old Dashboard is still mounted, which is what leaves the row on
    // screen and able to speak.
    await expect(dashboardHeading).toBeVisible();
    // The transition has not committed, so the URL has not moved.
    expect(page.url()).toBe(dashboardUrl);

    // The request is described, never an outcome.
    await expect(liveRegion).toHaveText("Opening appointment…");

    // NOTHING WAS HIDDEN. A label may fade to opacity-0 because its accessible
    // name survives; a treatment row may not, because its content is the
    // client's name and the caution line. The row still reads, and still names
    // itself to a screen reader.
    await expect(row).toContainText(client.name);
    await expect(appointmentLink).toHaveAccessibleName(new RegExp(client.name));

    if (opts.whilePending) await opts.whilePending(page);
  });

  await test.step("...and the pending presentation moved no layout at all", async () => {
    const pending = await rowBodyGeometry(row);
    // Still two flex items: the scrim did not become a track, and nothing
    // wrapped the children into one.
    expect(pending.inFlowCount).toBe(2);
    // Identical, not merely close — every number here is measured relative to
    // the anchor, so there is no legitimate source of drift between the two
    // reads. `toEqual` on the whole shape also catches a child that moved by
    // exactly as much as its sibling.
    expect(pending).toEqual(resting);
  });

  await test.step("the appointment arrives, exactly once, and the row returns to rest", async () => {
    gate.release();
    await expect(page).toHaveURL(new RegExp(`${appointmentPath}$`), {
      timeout: T,
    });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);

    // EXACTLY ONE navigation. A pending presentation that also started a
    // navigation of its own — an onClick beside the anchor's own activation —
    // would push two entries, and Back would land on a second copy of the
    // appointment instead of on the Dashboard.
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
        // An overlay stretched over a control that was already sized to fit is
        // one way a loading state ships a horizontal scrollbar the resting page
        // never had.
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
    // A pending presentation built on a click handler would be silent here, and
    // one built on an overlay that swallowed events would break activation
    // outright. This is still a real anchor: it takes focus, Enter activates it,
    // and the same acknowledgement appears.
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

/**
 * UI-01C — the CALENDAR TOOLBAR.
 *
 * Desktop only, and deliberately: on the week view the step nav is
 * `hidden md:flex`, because the mobile day view owns day navigation there. The
 * controls this test drives do not exist at 390px on that surface, so a phone
 * run would assert nothing.
 *
 * Date navigation is the regression risk here, not the acknowledgement — this
 * is the one surface where a wrong href silently shows the wrong week. So every
 * step reads the control's OWN href first and then asserts the URL it landed
 * on, which proves both that the destination is untouched and that the tap
 * navigated exactly once.
 */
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
    // The normal-speed control. A mechanism that leaks pending UI fails here,
    // before anything is held — and this is also the date-navigation
    // regression check: one tap moves exactly one week, to the href the
    // toolbar itself was rendering.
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

    // Still the old week. The acknowledgement is about the REQUEST and makes no
    // claim about which dates are arriving; the heading proves nothing moved.
    await expect(range).toHaveText(nextWeekRange);
    await expect(liveRegion).toHaveText("Loading calendar…");

    // The words that say what the control does survive the pending state, and
    // the arrow does not move under the finger — this is a segmented control
    // whose two arrows sit against each other inside one rounded border.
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
    // Still the week view underneath: the tab has not become current yet,
    // because the navigation has not committed.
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
    // The old calendar is still mounted and the URL has not moved.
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

// ===========================================================================
// UI-01D — the Client Profile tab bar
// ===========================================================================
//
// WHAT THIS ADDS THAT tests/components/profile-tab-bar.test.ts CANNOT
// -------------------------------------------------------------------
// That file pins the state machine by rendering the component with the
// transition forced, which is precise but is not a navigation. This one holds
// a REAL query-only RSC request and asserts the three things only a browser
// can show: that the acknowledgement is on screen before the destination
// exists, that `aria-current` does not move until the transition commits, and
// that keyboard focus survives the pending window.
//
// That last one is the regression with teeth. The tab bar used to set
// `disabled={pending && !isActive}`, and a browser blurs an element the moment
// it becomes disabled — so pressing Enter on a tab dropped focus to <body> and
// Tab restarted from the top of the page. No render assertion sees that; it is
// a live-DOM behaviour.
//
// WHY THE TAB BAR NEEDS THIS FILE'S GATE AND NOT A ROUTE BOUNDARY
// ---------------------------------------------------------------
// `?tab=` changes only the query, so the segment is unchanged, React reuses
// the tree, and no route fallback can render — the same structural reason
// UI-01A gave for the day navigation. Query-only navigation also needs neither
// `blockPrefetch` nor `holdPrefetch`: the destination is the pathname we are
// already on.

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
    const overview = tabRow.getByRole("tab", { name: "Overview" });
    const sessions = tabRow.getByRole("tab", { name: "Sessions" });
    // `:scope >` — the tab bar's OWN region, and deliberately not any region
    // inside it.
    //
    // RESP-CLIENT-INTAKE-01 gave the Treatment Photos control (both the mobile
    // and the md+ form) the shipped `PendingLink`, and that primitive mounts a
    // `role="status"` of its own. This nav therefore holds THREE regions now,
    // and the bare descendant match this line used to make resolved to all
    // three — Playwright strict mode, correctly, refused to guess.
    //
    // The distinction is structural, not incidental: the bar's own region is a
    // direct child of the <nav>, while each link's region is nested inside its
    // <a>. Scoping to the direct child says "the SECTION SWITCHER announced
    // this", which is the claim this test makes; `.first()`/`.last()` would
    // have restored a green by asserting against whichever region the markup
    // happened to emit first.
    const liveRegion = tabRow.locator(':scope > [role="status"]');

    await expect(overview).toBeVisible({ timeout: T });
    await expect(overview).toHaveAttribute("aria-current", "page");
    await expect(sessions).not.toHaveAttribute("aria-current", "page");
    // Mounted before it has anything to say — a polite region inserted
    // already holding its message is not reliably announced.
    await expect(liveRegion).toBeAttached();
    await expect(liveRegion).toHaveText("");

    const resting = await sessions.boundingBox();
    expect(resting).not.toBeNull();

    const gate = await holdNavigation(
      page,
      (url) => url.pathname === `/clients/${client.clientId}`,
    );

    // Activate from the KEYBOARD, so the focus assertion below is about a real
    // keyboard journey rather than a synthetic click.
    await sessions.focus();
    await timeFeedback(page, "profile.pending", '[data-testid="profile-tab-row"] [aria-busy="true"]', () =>
      page.keyboard.press("Enter"), "keydown");

    await test.step("pending: the target is busy, the current tab is still current", async () => {
      await expect(sessions).toHaveAttribute("aria-busy", "true");
      expect(gate.held()).toBeGreaterThan(0);

      // The contract, in two assertions: the tab being LEFT is still the
      // current one, and the tab being OPENED has not become current.
      await expect(overview).toHaveAttribute("aria-current", "page");
      await expect(sessions).not.toHaveAttribute("aria-current", "page");

      // No tab is disabled. This is what keeps focus where the practitioner
      // put it, and what lets them change their mind mid-flight.
      await expect(sessions).toBeEnabled();
      await expect(overview).toBeEnabled();
      await expect(
        tabRow.locator("button[disabled]"),
      ).toHaveCount(0);

      // Focus never left the control that was activated.
      await expect(sessions).toBeFocused();

      // The request is described, never an outcome.
      await expect(liveRegion).toHaveText("Opening Sessions…");

      await expect(sessions.getByText("Sessions", { exact: true })).toHaveCSS("opacity", "1");
      await expect(page.getByRole("tabpanel", { name: "Overview", exact: true })).toBeVisible();
      await expect(sessions).toHaveAccessibleName(/Sessions/);
      expect(await sessions.boundingBox()).toEqual(resting);

      // Query-only navigation invents no route-level loading state: the tab
      // bar is still mounted and the URL has not moved.
      await expect(tabRow).toBeVisible();
      expect(new URL(page.url()).searchParams.get("tab")).toBeNull();
    });

    await test.step("commit: the target becomes current and pending clears", async () => {
      gate.release();
      await expect(sessions).toHaveAttribute("aria-current", "page", {
        timeout: T,
      });
      expect(new URL(page.url()).searchParams.get("tab")).toBe("sessions");
      await expect(page.getByRole("tabpanel", { name: "Sessions", exact: true })).toBeVisible();
      await expect(overview).not.toHaveAttribute("aria-current", "page");
      await expect(tabRow.locator("[aria-busy]")).toHaveCount(0);
      await expect(liveRegion).toHaveText("");
    });

    await test.step("a second, unheld tab change leaves nothing behind", async () => {
      await page.unrouteAll({ behavior: "wait" });
      const personal = tabRow.getByRole("tab", { name: "Notes", exact: true });
      await personal.click();
      await expect(personal).toHaveAttribute("aria-current", "page", {
        timeout: T,
      });
      await expect(tabRow.locator("[aria-busy]")).toHaveCount(0);
      await expect(liveRegion).toHaveText("");
    });
  });
});

// ===========================================================================
// UI-01E — the navigation touch-target floor
// ===========================================================================
//
// WHY THIS LIVES IN A BROWSER FILE AND NOT A COMPONENT TEST
// ---------------------------------------------------------
// The claim is geometric and it is about the element that RECEIVES THE TAP. A
// class assertion cannot make it: `min-height` is inert on an inline box, so
// `min-h-[44px]` on a bare <a> compiles, reads correctly in source, and does
// nothing at all — which is exactly the shape of the defect being repaired
// here. Only a real layout engine settles it, and only `elementFromPoint`
// proves the measured box is the hit target rather than some parent.
//
// The `inline-flex` half of the recipe is therefore load-bearing and travels
// WITH the min-height; that pairing is what components/ui/control-base.ts
// documents, and removing either half turns these assertions red.
//
// Measure the profile back link at desktop width and the photo session link
// at 390px, where the gallery filters stack.

/** Every UI-01E claim about one repaired control, measured in the layout engine. */
async function provesTheTouchFloor(page: Page, control: Locator, label: string) {
  await expect(control).toBeVisible({ timeout: T });
  // elementFromPoint only answers inside the viewport; a control below the fold has no hit target yet.
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  expect(box, `${label}: no box`).not.toBeNull();

  // 1 + 2. The floor itself, in BOTH dimensions.
  expect(box!.width, `${label}: width`).toBeGreaterThanOrEqual(44);
  expect(box!.height, `${label}: height`).toBeGreaterThanOrEqual(44);

  // 3-6. The measured box IS the hit target, at its centre and at both far
  // corners, and no neighbour steals an edge. Without this a parent's geometry
  // could satisfy the assertions above while the tap still lands on a 14px
  // line of text.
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
  // A rounded corner is not part of the control, so the corner probes sit just
  // inside the curve. The edge probes keep the full 2px reach on every side.
  const radius = await control.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0);
  expect(radius, `${label}: corner radius`).toBeLessThanOrEqual(12);
  const inset = Math.max(2, Math.ceil(radius * (1 - Math.SQRT1_2)) + 1);
  expect(await owns(x + inset, y + inset), `${label}: top-left`).toBe(true);
  expect(await owns(x + width - inset, y + height - inset), `${label}: bottom-right`).toBe(true);
  expect(await owns(x + width / 2, y + 2), `${label}: top edge`).toBe(true);
  expect(await owns(x + width / 2, y + height - 2), `${label}: bottom edge`).toBe(true);
  expect(await owns(x + 2, y + height / 2), `${label}: left edge`).toBe(true);
  expect(await owns(x + width - 2, y + height / 2), `${label}: right edge`).toBe(true);

  // 7 + 8. The repair is geometry only: the control is still focusable, still
  // activates from the keyboard, and still exposes its accessible name.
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

    // Still navigates. The repair changed the box, not the destination.
    await page.getByRole("link", { name: "← Clients" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Clients" }),
    ).toBeVisible({ timeout: T });
  });
});

test.describe("UI-01E navigation touch floor — 390px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the mobile Show all sessions link meets 44x44 and clears the photo session filter", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const { clientId, previousSessionId } = await seedE2eClientWithPreviousAreas(seed);
    await loginAsOwner(page, seed);
    const destination = `/clients/${clientId}?tab=photos`;
    await page.goto(`${destination}&photo_session=${previousSessionId}`);

    const photos = page.getByRole("link", { name: "Show all sessions" });
    await provesTheTouchFloor(page, photos, "show all sessions");

    await photos.click();
    await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === destination, { timeout: T });
    await expect(photos).toHaveCount(0);
  });
});

// ---------------------------------------------------------------------------
// NAV-ACK-01 — acknowledgement that OUTLIVES the control that started it.
// DESIGN.md contract 2d. Owner product ruling 2026-09-18 (NOT UX-01, NOT UX-03).
//
// Everything above this line proves contract 2c: the mark is painted ON the
// tapped control, which is correct because that control survives its own press.
//
// MobileMenu and GlobalSearch are the case where it does not. Both render their
// links inside a panel gated on `open`, and both close on activation by
// deliberate, documented contract — MobileMenu.tsx records that PR #229 exists
// to close "on every link tap (including the current page's link)". So the
// anchor is destroyed by the same click that starts the navigation, and
// `useLinkStatus` dies with it.
//
// THE LOAD-BEARING ASSERTION IS THEREFORE:  PANEL GONE + MARK STILL VISIBLE.
// Asserting only "a mark appears" would pass against the rejected patch, which
// paints for one frame and vanishes. Every proof below checks the panel is gone
// FIRST, and only then looks for the acknowledgement.
// ---------------------------------------------------------------------------

/** The mark NAV-ACK paints on the retained root. */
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

    // Installed before the shell renders, so Records is never prefetched and
    // the tap must issue the cold request this gate holds open.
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
    // Mounted before anything is pending, and silent.
    await expect(liveRegion).toBeAttached();
    await expect(liveRegion).toHaveText("");
    await expect(shellAcknowledgement(page)).toHaveCount(0);

    // Geometry is captured at rest so the mark can be proved not to move it.
    const resting = await trigger.boundingBox();
    expect(resting).not.toBeNull();

    await trigger.click();
    const panel = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(panel).toBeVisible();

    const records = panel.getByRole("link", { name: "Records" });
    await expect(records).toBeVisible();
    const historyBefore = await page.evaluate(() => window.history.length);
    await records.click();

    // 1. THE PANEL IS GONE. Asserted FIRST — this is what makes the next
    //    assertion load-bearing rather than decorative.
    await expect(panel).toHaveCount(0);

    // 2. AND THE ACKNOWLEDGEMENT IS STILL THERE.
    await expect(shellAcknowledgement(page)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);

    // 3. It says what was requested, once, and never an outcome.
    await expect(liveRegion).toHaveText("Opening Records…");

    // 4. Focus did not fall to <body> when the panel unmounted.
    expect(await activeElementIsNotBody(page)).not.toBe("BODY");

    // 5. The trigger did not resize under the mark.
    expect(await trigger.boundingBox()).toEqual(resting);

    // 6. We are still on the old page: nothing has committed yet.
    expect(new URL(page.url()).pathname).toBe("/dashboard");

    gate.release();

    await expect(
      page.getByRole("heading", { level: 1, name: /Record Keeping/i }),
    ).toBeVisible({ timeout: T });
    await expect(shellAcknowledgement(page)).toHaveCount(0);
    await expect(liveRegion).toHaveText("");

    // 7. EXACTLY ONE NAVIGATION HAPPENED.
    //
    //    Counted from session history, not from requests. Under `holdPrefetch`
    //    the tap REUSES the speculative request rather than issuing its own —
    //    measured — so counting non-prefetch RSC requests reports 0 for a
    //    navigation that plainly occurred, and counting gate hits would pin
    //    Next's prefetch-reuse behaviour rather than ours. A second push would
    //    add a second entry whichever way the request was served.
    //
    //    The structural half is assertion 1: the panel is GONE, so the link
    //    that could fire again no longer exists. `navLockRef` covers the
    //    remaining window — two clicks in one tick, before React commits — and
    //    that is pinned in tests/components/nav-ack-01-shell-handoff.test.ts.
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

    // The link for the page we are already on. There is no route change to
    // wait for, so a mechanism that waited for one would strand here forever.
    await panel.getByRole("link", { name: "Dashboard" }).click();

    // The documented PR #229 behaviour is preserved: it closes anyway.
    await expect(panel).toHaveCount(0);

    // And the acknowledgement clears itself, because the transition settles on
    // a no-op exactly as it does on a commit.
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
    await timeFeedback(page, "search.mobile.pending", "[data-nav-pending]", () => result.click());

    // The panel — and the query it held — are gone.
    await expect(field).toHaveCount(0);
    // The acknowledgement is not.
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

    // The dropdown is gone…
    await expect(result).toHaveCount(0);
    // …and did NOT re-open when focus was restored to the input that opens on
    // focus. That suppression is one-shot and this is what proves it.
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

// NAV-ACK-01 · the anchored destination, on the page it targets.
//
// Codex P2 on #731. lib/search/navigation-registry.ts ships 34 anchored
// entries, so "already on this pathname" does NOT mean "nothing to do". The
// same-route guard runs AFTER preventDefault(), so treating an anchor jump as
// a no-op made the press do literally nothing: panel closed, no scroll, no URL
// change. This is the browser proof that it navigates — and, just as
// deliberately, that it is NOT acknowledged, because an in-page jump commits
// synchronously and has no pending interval to paint.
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

    // THE REGRESSION, as a user would meet it: the URL must carry the anchor.
    await expect(page).toHaveURL(/\/settings\/booking\/window$/, { timeout: T });

    // The panel still closes, exactly as for any other activation.
    await expect(field).toHaveValue("");

    // And nothing is armed — there is no navigation interval to acknowledge.
    await expect(shellAcknowledgement(page)).toHaveCount(0);

    // The control the entry names is actually on screen.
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

/**
 * NAV-ACK-02 — the PRIMARY navigation.
 *
 * NAV-ACK-01 shipped the acknowledgement contract and adopted it in the mobile
 * menu, global search and account menu. `app/(app)/layout.tsx` — the seven
 * highest-frequency anchors in the product — kept plain `next/link`. This is
 * the browser proof for those seven.
 *
 * WHY THE TWO SHELLS ARE DRIVEN SEPARATELY, AND BY DIFFERENT CONTROLS.
 * The horizontal tab row is `hidden … lg:flex` (PR #228): on a phone it does
 * not exist, and a 390px run that located `nav-records` would assert nothing
 * and pass forever. The compact shell's always-visible controls are the
 * WORDMARK and the BELL, so that is what the phone test drives. Getting this
 * wrong is the standing trap on this file — the calendar-toolbar block above
 * records the same one.
 *
 * WHY `holdPrefetch` AND NOT `blockPrefetch` — MEASURED HERE, NOT ASSUMED.
 * These five tests were first written with `blockPrefetch: true`, copying the
 * UI-01B segment-change helper. All five failed in CI (run 35417482448, shard
 * 3) the same way: `[data-link-pending]` never appeared and `gate.held()` was
 * ZERO — no RSC request was made at all. That is the fallback `holdNavigation`
 * already documents from `/calendar/<id>`: with the speculative fetch ABORTED,
 * the tap stops performing a client navigation and issues a plain DOCUMENT
 * request instead. A full page load replaces the tree wholesale, so there is
 * no transition for `useLinkStatus` to report and no pending presentation of
 * any kind could have passed.
 *
 * So the abort was testing a path production never takes. HOLDING the
 * speculative request keeps the router cache just as empty while leaving every
 * request successful, which is what makes the tap the ordinary soft navigation
 * this file exists to observe. `blockPrefetch` is right for the `/clients/`
 * segment above and wrong for these; the difference is per-destination and has
 * to be measured, which is why every test below also asserts `tapHolds`.
 */

/** The primary nav's own landmark, so a test binds to it and not to a position. */
function primaryNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Primary navigation" });
}

/**
 * WHERE THE NON-VACUITY OF THESE TESTS ACTUALLY COMES FROM.
 *
 * Under `holdPrefetch` a request counter cannot carry it, and it is worth
 * saying why rather than leaving the next reader to re-derive it.
 *
 * WHAT THE ROUTER ACTUALLY DOES ON A CLICK DURING A HELD PREFETCH. An earlier
 * revision of this comment asserted that the click "issues no second request
 * at all". That is WRONG, it contradicted a passing assertion 100 lines below
 * it, and a reviewer reasoned from it to a finding the run disproves. Both
 * things happen, not one:
 *
 *   1. The prefetch entry is REUSED. Next stores a prefetch as a lazily
 *      created router-cache entry whose `data` is a PROMISE, and
 *      `getOrCreatePrefetchCacheEntry` returns that entry while it is still
 *      valid (router-reducer/prefetch-cache-utils.js). It is in the cache from
 *      the moment the prefetch STARTS, so the click does not re-issue it.
 *   2. AND the navigation still makes its OWN request. `<Link>` prefetches
 *      with `PrefetchKind.AUTO`, which for a dynamic authenticated route —
 *      every destination here — returns a tree with DYNAMIC HOLES. The
 *      navigate reducer then calls `fetchServerResponse` to fill them
 *      (router-reducer/reducers/navigate-reducer.js:285-302: "The prefetched
 *      tree has dynamic holes in it. We initiate a dynamic request to fill
 *      them in."). That request carries `RSC: 1` and NOT
 *      `next-router-prefetch: 1`.
 *
 * So on these destinations `held` EXCEEDS `prefetchesHeld`, and the
 * non-prefetch navigation count is exactly ONE — which is what the "exactly
 * one navigation was made" steps assert, and what they measured passing at
 * 7fdbc9cf. Fact (2) is what makes a duplicate push visible as a second
 * request; fact (1) is why the prefetch must be held rather than aborted.
 *
 * The anti-vacuity claim is nonetheless made from what is OBSERVABLE rather
 * than from a counter, because no count can distinguish "pending" from
 * "already committed". Every test below asserts all four together:
 *
 *   1. something for this destination is in flight and THIS TEST is holding it
 *      (`held() > 0` and `prefetchesHeld() > 0`);
 *   2. the destination does not exist yet;
 *   3. the URL has not moved — the transition has not committed;
 *   4. releasing the gate lands it.
 *
 * (2) and (3), asserted WHILE the mark is on screen, are what a cached or
 * already-committed navigation cannot satisfy: if nothing were pending the
 * destination would already be rendered. A counter alone proves neither.
 */

test.describe("NAV-ACK-02 primary navigation — desktop", () => {
  test("the Records tab acknowledges before the destination exists, and navigates once", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await loginAsOwner(page, seed);

    // Count what actually reaches the network: the acknowledgement must not
    // start a navigation of its own, and must not double one.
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

    // The live region is mounted and EMPTY before anything is pending. A
    // status node inserted already carrying its message is not reliably
    // announced; pending-link.tsx records that bug shipping once.
    const liveRegion = tab.locator('[role="status"]');
    await expect(liveRegion).toBeAttached();
    await expect(liveRegion).toHaveText("");
    await expect(tapAcknowledgement(tab)).toHaveCount(0);

    const resting = await tab.boundingBox();
    expect(resting).not.toBeNull();

    await tab.click();

    await test.step("acknowledged before the destination exists", async () => {
      await expect(tapAcknowledgement(tab)).toBeVisible({ timeout: T });
      // Anti-vacuity, limb 1 of 4 — see the note above the describe block.
      // A counter alone cannot carry this under `holdPrefetch`; limbs 2 and 3
      // (destination absent, URL unmoved) are asserted a few lines down, and
      // limb 4 (it lands on release) in the next step.
      expect(gate.held()).toBeGreaterThan(0);
      expect(gate.prefetchesHeld()).toBeGreaterThan(0);

      // This is what a segment change does with no route boundary: the OLD
      // page is still mounted and fully painted. That is exactly why the
      // control the finger is on is the only thing that can speak.
      await expect(dashboardHeading).toBeVisible();
      await expect(destination).toHaveCount(0);

      // The request is described. Never an outcome.
      await expect(liveRegion).toHaveText("Opening Records…");

      // NO LAYOUT SHIFT. The mark is absolutely positioned inside an anchor
      // the primitive makes `relative`, so the tab cannot change width and
      // cannot shove its siblings under a moving thumb.
      expect(await tab.boundingBox()).toEqual(resting);

      // ONLY THE PRESSED CONTROL SPEAKS, and this slice is where that claim
      // gets expensive: seven anchors now read navigation state, six of them
      // in one row. `useLinkStatus` reports the <Link> that OWNS the
      // navigation, not the router's global state — if it were global, the
      // whole nav row would light up on every press and the acknowledgement
      // would stop meaning "the thing you touched". One mark, app-wide.
      await expect(page.locator("[data-link-pending]")).toHaveCount(1);
      await expect(
        tapAcknowledgement(page.getByTestId("nav-dashboard")),
      ).toHaveCount(0);
      await expect(
        tapAcknowledgement(page.getByTestId("nav-wordmark")),
      ).toHaveCount(0);

      // The accessible name survives the fade — `opacity-0`, not `hidden`.
      await expect(tab).toHaveAccessibleName(/Records/i);

      // Nothing has committed, so the URL has not moved.
      expect(page.url()).toBe(dashboardUrl);
    });

    await test.step("release -> it lands, and every mark clears", async () => {
      gate.release();
      await expect(destination).toBeVisible({ timeout: T });
      expect(new URL(page.url()).pathname).toBe("/records");
      await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    });

    await test.step("exactly one navigation was made", async () => {
      // PendingLink registers no click handler and starts no navigation; it
      // only reads Next's own state. A mechanism that pushed as well would
      // show up here as TWO.
      //
      // ONE, not zero: the counted request is the navigate reducer's dynamic
      // request that fills the AUTO prefetch's dynamic holes (see the note
      // above this describe block). It carries `RSC: 1` and no
      // `next-router-prefetch: 1`, which is exactly what this listener admits.
      expect(recordsRequests).toBe(1);
    });
  });

  test("Enter on the focused tab is acknowledged, and still navigates once", async ({
    page,
  }) => {
    // An acknowledgement built on a click handler would be silent here, and one
    // built on an overlay that swallowed events would break activation
    // outright. These are still real anchors: they take focus, Enter activates
    // them, and the same mark appears.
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
    await timeFeedback(page, "navigation.keyboard.pending", '[data-testid="nav-clients"] [data-link-pending]',
      () => page.keyboard.press("Enter"), "keydown");

    await expect(tapAcknowledgement(tab)).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    expect(gate.prefetchesHeld()).toBeGreaterThan(0);
    // Limbs 2 and 3: the destination does not exist and the URL has not moved,
    // asserted WHILE the mark is on screen. This is the half a counter cannot
    // carry — a cached navigation would already have committed here.
    await expect(
      page.getByRole("heading", { level: 1, name: "Clients" }),
    ).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe("/dashboard");
    await expect(tab.locator('[role="status"]')).toHaveText("Opening Clients…");
    // Focus is not stolen by the mark: the anchor still owns it.
    await expect(tab).toBeFocused();

    gate.release();
    await expect(page).toHaveURL(/\/clients$/, { timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
    // ONE, for the same reason as the Records step above: the AUTO prefetch's
    // dynamic-hole fill is a non-prefetch RSC request, and a second push would
    // read as two.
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
      // If this ever becomes visible at 390px, the assertions below are
      // testing a different shell than the one a practitioner uses on a phone.
      await expect(primaryNav(page)).toBeHidden();
    });

    // THE BELL IS IN THE DOM TWICE, and a bare getByTestId would resolve to
    // both and fail strict mode. `<NotificationsBell>` renders once in the
    // desktop group (`hidden … lg:flex`) and once in the mobile group
    // (`flex … lg:hidden`) — PR #229, and tests/app/mobile-ux.test.ts pins the
    // count at exactly 2. CSS decides which one a practitioner can touch, so
    // the proof has to bind to the one that is actually on screen.
    const bell = page.locator('[data-testid="nav-notifications"]:visible');
    const icon = bell.locator("svg");
    await expect(bell).toHaveCount(1);
    await expect(bell).toBeVisible();

    const bellAtRest = await bell.boundingBox();
    expect(bellAtRest!.height).toBeGreaterThanOrEqual(44);
    expect(bellAtRest!.width).toBeGreaterThanOrEqual(44);

    await bell.click();
    const all = page.getByRole("dialog", { name: "Notifications" }).getByRole("link", { name: "View all notifications" });
    await all.click();

    await test.step("the link acknowledges at once, and the bell does not move", async () => {
      await expect(tapAcknowledgement(all)).toBeVisible({ timeout: T });
      expect(gate.held()).toBeGreaterThan(0);
      expect(gate.prefetchesHeld()).toBeGreaterThan(0);
      await expect(
        page.getByRole("heading", { level: 1, name: "Notifications" }),
      ).toHaveCount(0);
      expect(new URL(page.url()).pathname).toBe("/records");
      await expect(icon).toBeVisible();
      expect(await bell.boundingBox()).toEqual(bellAtRest);
      await expect(all.locator('[role="status"]')).toHaveText("Opening Notifications…");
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
    // Limbs 2 and 3, while the mark is on screen.
    await expect(
      page.getByRole("heading", { level: 1, name: "Dashboard" }),
    ).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe("/records");
    await expect(wordmark.locator('[role="status"]')).toHaveText(
      "Opening Dashboard…",
    );
    // The wordmark sits beside the menu trigger; a control that grew on press
    // would shove it sideways.
    expect(await wordmark.boundingBox()).toEqual(resting);
    await expect(wordmark).toHaveAccessibleName("Go to Dashboard");

    gate.release();
    await expect(page).toHaveURL(/\/dashboard$/, { timeout: T });
    await expect(page.locator("[data-link-pending]")).toHaveCount(0);
  });
});

test.describe("NAV-ACK-02 reduced motion — desktop", () => {
  test("the mark still appears when the rotation is removed", async ({ page }) => {
    // emulateMedia rather than a `test.use({ reducedMotion })` fixture: that
    // fixture is not in this Playwright version's options type, and typecheck
    // is part of the gate. Without it the assertion reads the HOST's setting
    // and proves nothing.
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

    await timeFeedback(page, "navigation.reduced-motion.pending", '[data-testid="nav-calendar"] [data-link-pending]',
      () => tab.click());

    // The state change is a SHAPE, never colour alone and never motion alone:
    // reduced motion drops the rotation and keeps the ring, so the mark is
    // still on screen and the live region still speaks.
    const mark = tapAcknowledgement(tab);
    await expect(mark).toBeVisible({ timeout: T });
    expect(gate.held()).toBeGreaterThan(0);
    expect(gate.prefetchesHeld()).toBeGreaterThan(0);
    // Limbs 2 and 3, while the mark is on screen.
    await expect(
      page.getByRole("heading", { level: 1, name: "Calendar" }),
    ).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe("/dashboard");
    await expect(tab.locator('[role="status"]')).toHaveText("Opening Calendar…");
    expect(await tab.boundingBox()).toEqual(resting);

    // COMPUTED, not the class list. `motion-reduce:animate-none` is in the
    // className whether or not the media query matches, so asserting the class
    // would pass with the emulation removed and prove nothing about reduced
    // motion. Read what the media query actually changed.
    await expect
      .poll(() => mark.evaluate((el) => getComputedStyle(el).animationName))
      .toBe("none");
    // And the ring is CLOSED rather than left as a broken quarter-circle —
    // the still frame has to read as a deliberate glyph. `border-t-transparent`
    // is overridden by `motion-reduce:border-t-current`, so the top border
    // resolves to the same colour as the rest.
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
    await timeFeedback(page, "settings.pending", 'a[href="/settings/availability#special-hours"] [data-link-pending]',
      () => result.click());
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
