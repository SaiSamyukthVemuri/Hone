import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  getStudioTimezone,
  seedE2eActiveCardOnFile,
  seedE2eCardOnFileCapability,
  seedE2eDashboardClient,
  seedE2eDashboardMemoryClient,
  seedE2eFullDetailSentinels,
  sql,
  seedE2eIntake,
  seedE2eStudio,
  seedE2eTodayAppointment,
  seedPinnedNote,
  type E2eSeed,
} from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { ensureLastVisitDetailsOpen, closeLastVisitDetails } from "./helpers/last-visit-details";
import { openEveryVisit, openVisit, visitRows } from "./helpers/today-row";

// Chloe, on production, after day navigation shipped:
//
//   "It looks wonky. No pinned notes or anything else I usually see."
//
// She had opened a FUTURE day to prepare for it. The briefing suppressed the
// whole preparation layer off Today, so the row collapsed to name / card /
// intake / actions — technically truthful and practically useless.
//
// This spec reproduces that day and asserts the preparation is back, WITHOUT
// the relationship claims that off-Today must never make.

const T = 30_000;

function localDay(tz: string, offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function row(page: Page, name: string): Locator {
  return page.locator("li").filter({ hasText: name }).first();
}

async function seedOn(seed: E2eSeed, label: string, minutesFromNow: number) {
  const client = await seedE2eDashboardClient(seed, { label });
  await seedE2eTodayAppointment(seed, {
    clientId: client.clientId,
    startsMinutesFromNow: minutesFromNow,
    endsMinutesFromNow: minutesFromNow + 45,
  });
  return client;
}

// Three days out — far enough that the heading is a bare date, which is the
// case that rendered the same string twice.
const OFFSET = 3;

test.describe("preparing a future day", () => {
  test("a returning client three days out shows real preparation, and no relationship claim", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const tz = await getStudioTimezone(seed.studioId);
    await seedE2eCardOnFileCapability(seed);

    // A. the returning treatment client — card, pin, prior treatment, plan note.
    const { clientId } = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: "Avoid the jawline",
      nextVisitNote: "Lower the energy one step",
    });
    await seedE2eActiveCardOnFile(seed, clientId);
    await seedPinnedNote(seed.studioId, clientId, "Prefers the 2pm slot");
    await seedE2eTodayAppointment(seed, {
      clientId,
      startsMinutesFromNow: OFFSET * 24 * 60 + 60,
      endsMinutesFromNow: OFFSET * 24 * 60 + 105,
    });

    // B. the new consultation client — no card, intake awaiting review.
    const newClient = await seedOn(seed, "Fresh Consult", OFFSET * 24 * 60 + 180);
    await seedE2eIntake(seed.studioId, newClient.clientId, "submitted");

    await loginAsOwner(page, seed);
    await page.goto(`/dashboard?day=${localDay(tz, OFFSET)}`);

    await test.step("1. the date is printed ONCE", async () => {
      // The screenshot showed "Sunday, August 23" stacked over itself.
      const label = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        weekday: "long",
        month: "long",
        day: "numeric",
      }).format(new Date(Date.now() + OFFSET * 86_400_000));
      await expect(
        page.getByRole("heading", { level: 2, name: label, exact: true }),
      ).toBeVisible({ timeout: T });
      await expect(page.getByText(label, { exact: true })).toHaveCount(1);
    });

    const returning = row(page, "Memory Client");

    await test.step("2. the PINNED note is there — it always was", async () => {
      await expect(returning.getByText("Prefers the 2pm slot")).toBeVisible({
        timeout: T,
      });
    });

    await test.step("3. the previous treatment is back", async () => {
      await openVisit(returning);
      await expect(returning.getByTestId("dashboard-memory-compact")).toBeVisible();
      await expect(returning.getByTestId("dashboard-memory-toggle")).toBeVisible();
    });

    await test.step("4. the plan belongs to the earlier appointment and is absent from this one", async () => {
      await expect(returning.getByTestId("dashboard-prep-remember")).toHaveCount(0);
      await expect(returning).not.toContainText("Lower the energy one step");
    });

    await test.step("5. one click opens the full recorded settings in the same row", async () => {
      await ensureLastVisitDetailsOpen(returning.getByRole("button", { name: /^Last visit details for / }));
      await expect(returning.getByTestId("dashboard-memory-full")).toBeVisible({
        timeout: T,
      });
      await expect(returning.getByTestId("dashboard-memory-full")).toContainText("27.12 MHz");
      await expect(returning.getByTestId("dashboard-memory-full")).toContainText("Synchro");
      await expect(returning.getByTestId("dashboard-memory-full")).not.toContainText("Lower the energy one step");
      expect(new URL(page.url()).pathname).toBe("/dashboard");
    });

    await test.step("6. #598 survives — card status and the actions", async () => {
      await openVisit(row(page, newClient.name));
      await expect(
        returning.locator('[data-card-status="card_on_file"]'),
      ).toBeVisible();
      await expect(
        row(page, newClient.name).locator('[data-card-status="no_card"]'),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "Notes", exact: true }).first()).toBeVisible();
      await expect(page.getByRole("link", { name: /review intake/i }).first()).toBeVisible();
    });

    await test.step("7. NO relationship claim is made on either row", async () => {
      // The rule that survives from V1: off Today the page does not ask
      // new-vs-returning, so it must not answer it — in either direction, and
      // for either client.
      await expect(page.getByText("New client · No charted history yet")).toHaveCount(0);
      await expect(page.getByText("Returning client")).toHaveCount(0);
      await expect(page.getByText("Before today", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Review Before Today")).toHaveCount(0);
    });

    await test.step("8. the genuinely new client gets no fabricated history", async () => {
      const fresh = row(page, newClient.name);
      await expect(fresh.getByTestId("dashboard-memory-compact")).toHaveCount(0);
      await expect(fresh.getByTestId("dashboard-memory-unavailable")).toHaveCount(0);
      await expect(fresh.getByTestId("dashboard-prep-remember")).toHaveCount(0);
    });
  });

  test("Today shows its own plan, its caution, pinned notes and previous treatment", async ({ page }) => {
    const seed = await seedE2eStudio();
    const { clientId } = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: "Avoid the jawline",
      nextVisitNote: "Lower the energy one step",
    });
    await seedPinnedNote(seed.studioId, clientId, "Prefers the 2pm slot");
    await loginAsOwner(page, seed);

    await test.step("9. Today shows the plan for this appointment and the caution", async () => {
      await page.goto("/dashboard");
      await expect(
        page.getByRole("heading", { level: 2, name: "Today", exact: true }),
      ).toBeVisible({ timeout: T });
      const today = row(page, "Memory Client");
      await expect(today.getByTestId("today-row-toggle")).toHaveAttribute("aria-expanded", "false");
      await expect(today.getByTestId("today-row-caution")).toBeVisible();
      await expect(today.getByTestId("today-row-caution")).toContainText("Avoid the jawline");
      await expect(today.getByText("Prefers the 2pm slot")).toBeVisible();
      await expect(today.getByTestId("today-row-note-mark")).toHaveText("Note for this visit");
      await openVisit(today);
      await expect(today.getByTestId("dashboard-prep-remember")).toBeVisible();
      await expect(today.getByTestId("dashboard-prep-remember")).toHaveText("From last visit, for this visit Lower the energy one step");
      await expect(today.getByTestId("dashboard-memory-compact")).toBeVisible();
      await expect(page.getByText("Review Before Today").first()).toBeVisible();
    });

    await test.step("10. the plan note is NOT printed twice on Today", async () => {
      const today = row(page, "Memory Client");
      await expect(today.getByTestId("dashboard-prep-remember")).toHaveCount(1);
      await expect(today.getByText(/Lower the energy one step/)).toHaveCount(1);
    });

    await test.step("11. the heading and its sub-line differ on Today", async () => {
      await expect(
        page.getByRole("heading", { level: 2, name: "Today", exact: true }),
      ).toBeVisible();
      await expect(page.getByText(/^\w+day, \w+ \d+$/).first()).toBeVisible();
    });
  });
});

test.describe("preparing a future day — 390px phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the day control is one compact group and nothing overflows", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const tz = await getStudioTimezone(seed.studioId);
    const { clientId } = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
      nextVisitNote: "Lower the energy one step",
    });
    await seedPinnedNote(seed.studioId, clientId, "Prefers the 2pm slot");
    await seedE2eTodayAppointment(seed, {
      clientId,
      startsMinutesFromNow: OFFSET * 24 * 60 + 60,
      endsMinutesFromNow: OFFSET * 24 * 60 + 105,
    });
    await loginAsOwner(page, seed);

    await test.step("12. all three segments are present on EVERY day", async () => {
      // Including today: the middle segment used to be omitted there, which
      // moved "Next →" ~66px under a thumb that was tapping it repeatedly.
      await page.goto("/dashboard");
      for (const id of ["dashboard-prev-day", "dashboard-today", "dashboard-next-day"]) {
        await expect(page.getByTestId(id), id).toBeVisible({ timeout: T });
      }
      const onToday = await page.getByTestId("dashboard-next-day").boundingBox();

      await page.goto(`/dashboard?day=${localDay(tz, OFFSET)}`);
      for (const id of ["dashboard-prev-day", "dashboard-today", "dashboard-next-day"]) {
        await expect(page.getByTestId(id), id).toBeVisible({ timeout: T });
      }
      const onOther = await page.getByTestId("dashboard-next-day").boundingBox();
      // The arrow does not move between days.
      expect(Math.abs(onOther!.x - onToday!.x), "Next → shifted between days").toBeLessThan(2);
    });

    await test.step("13. every control still clears 44px and fits", async () => {
      for (const id of ["dashboard-prev-day", "dashboard-today", "dashboard-next-day"]) {
        const box = await page.getByTestId(id).boundingBox();
        expect(box!.height, `${id} height`).toBeGreaterThanOrEqual(44);
        expect(box!.x, `${id} left`).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width, `${id} right`).toBeLessThanOrEqual(390);
      }
    });

    await test.step("14. EVERY actionable control on the row is a real touch target", async () => {
      // Measured, not asserted from class names: the rendered hit box is the
      // thing a thumb has to find. The disclosure toggle was omitted from this
      // loop once already, and shipped at the height of its own 11px text
      // while every control around it was 44px.
      const client = row(page, "Memory Client");
      await openVisit(client);
      for (const action of [
        client.getByTestId("today-row-toggle"),
        client.getByRole("button", { name: "Checkout", exact: true }),
        client.getByRole("link", { name: "Rebook", exact: true }),
        client.getByRole("link", { name: "Chart", exact: true }),
        client.getByRole("link", { name: "Open client", exact: true }),
      ]) {
        await expect(action).toBeVisible();
        expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }

      const toggle = page.getByTestId("dashboard-memory-toggle").first();
      await expect(toggle).toBeVisible();
      const toggleBox = await toggle.boundingBox();
      expect(toggleBox!.height, "disclosure toggle height").toBeGreaterThanOrEqual(44);
      expect(toggleBox!.x, "disclosure toggle left").toBeGreaterThanOrEqual(0);
      expect(
        toggleBox!.x + toggleBox!.width,
        "disclosure toggle right",
      ).toBeLessThanOrEqual(390);
      // The type stays small and quiet — the BOX grew, not the typography.
      const fontSize = await toggle.evaluate(
        (el) => getComputedStyle(el).fontSize,
      );
      expect(fontSize, "toggle typography should stay quiet").toBe("12px");
    });

    await test.step("14b. and it still opens and closes under a thumb", async () => {
      const toggle = page.getByTestId("dashboard-memory-toggle").first();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await toggle.tap();
      await expect(page.getByTestId("dashboard-memory-full").first()).toBeVisible({ timeout: T });
      await toggle.tap();
      await expect(page.getByTestId("dashboard-memory-full")).toHaveCount(0);
    });

    await test.step("15. no horizontal overflow at 390px", async () => {
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, "page scrolls sideways").toBeLessThanOrEqual(0);
    });

    await test.step("16. the prep the practitioner came for is on screen", async () => {
      await expect(page.getByText("Prefers the 2pm slot")).toBeVisible();
      await closeLastVisitDetails(page.getByTestId("dashboard-memory-toggle").first());
      await expect(page.getByTestId("dashboard-memory-compact")).toBeVisible();
      await expect(page.getByTestId("dashboard-prep-remember")).toHaveCount(0);
    });
  });
});

// ===========================================================================
// DATA MINIMISATION — the full clinical record must not reach the browser
// until the practitioner asks for it.
// ===========================================================================
//
// The compact row paints four things. The full model carries the treated areas,
// machine settings, probe LOT NUMBER, tolerance, reaction and numbing notes and
// the practitioner's narrative — for every client on the day. Collapsing that
// in the DOM changes what is RENDERED, not what is TRANSPORTED, so this asserts
// the transport boundary directly, with sentinel values that exist nowhere else.

test.describe("the full treatment is not in the page payload (each row loads its own through the studio-checked action)", () => {
  const SENTINELS = {
    probeLot: "SENTINELLOT-77Q",
    reactionNote: "SENTINELREACTION-erythema-noted",
    numbingNote: "SENTINELNUMBING-lidocaine-4pct",
    entryComment: "SENTINELCOMMENT-third-pass-slow",
  };

  test("no full-detail value is in the page payload, and it is in the row once loaded", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const tz = await getStudioTimezone(seed.studioId);
    const { clientId } = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: "Avoid the jawline",
      nextVisitNote: "Lower the energy one step",
    });
    await seedE2eFullDetailSentinels(seed.studioId, clientId, SENTINELS);
    await seedE2eTodayAppointment(seed, {
      clientId,
      startsMinutesFromNow: OFFSET * 24 * 60 + 60,
      endsMinutesFromNow: OFFSET * 24 * 60 + 105,
    });
    await loginAsOwner(page, seed);

    const url = `/dashboard?day=${localDay(tz, OFFSET)}`;

    await test.step("17. the raw server response carries no full-detail value", async () => {
      // The strongest form of the check: the bytes the server sent, before any
      // script runs. This is where a Client Component prop would appear, in the
      // RSC flight payload inlined into the HTML.
      const res = await page.request.get(url);
      expect(res.status()).toBeLessThan(400);
      const body = await res.text();
      for (const [name, value] of Object.entries(SENTINELS)) {
        expect(body.includes(value), `${name} present in initial response body`).toBe(
          false,
        );
      }
    });

    await test.step("19. with the details hidden, the compact row still shows what it is meant to", async () => {
      await page.goto(url);
      await openEveryVisit(visitRows(page));
      await closeLastVisitDetails(page.getByTestId("dashboard-memory-toggle"));
      await expect(page.getByTestId("dashboard-memory-compact")).toContainText(
        "Last treatment:",
      );
      await expect(page.getByTestId("dashboard-prep-remember")).toHaveCount(0);
    });

    await test.step("20. with the details open, the full detail is present", async () => {
      await ensureLastVisitDetailsOpen(page.getByTestId("dashboard-memory-toggle"));
      await expect(page.getByTestId("dashboard-memory-full")).toBeVisible({
        timeout: T,
      });
      // The two-way half: without it, "never transported" would be satisfied by
      // a disclosure that is simply broken.
      await expect(page.getByTestId("dashboard-memory-full")).toContainText(
        SENTINELS.probeLot,
        { timeout: T },
      );
    });

    await test.step("21. reopening does not refetch", async () => {
      await page.getByTestId("dashboard-memory-toggle").click();
      await expect(page.getByTestId("dashboard-memory-full")).toHaveCount(0);
      let calls = 0;
      page.on("request", (r) => {
        if (r.method() === "POST" && r.url().includes("/dashboard")) calls += 1;
      });
      await page.getByTestId("dashboard-memory-toggle").click();
      await expect(page.getByTestId("dashboard-memory-full")).toContainText(
        SENTINELS.probeLot,
      );
      expect(calls, "the result is cached for the life of the row").toBe(0);
    });
  });

  test("opening one row does not load another row's chart", async ({ page }) => {
    const seed = await seedE2eStudio();
    const tz = await getStudioTimezone(seed.studioId);
    const a = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
      nextVisitNote: "Client A plan",
    });
    await seedE2eFullDetailSentinels(seed.studioId, a.clientId, SENTINELS);
    // `seedE2eDashboardMemoryClient` also books its client TODAY at a fixed
    // offset, so calling it twice trips the studio-wide overlap constraint.
    // This test only needs the FUTURE appointments, so release the slot.
    await sql(`delete from public.appointments where studio_id = $1`, [seed.studioId]);
    const b = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
      nextVisitNote: "Client B plan",
    });
    await sql(`delete from public.appointments where studio_id = $1`, [seed.studioId]);
    await seedE2eTodayAppointment(seed, {
      clientId: a.clientId,
      startsMinutesFromNow: OFFSET * 24 * 60 + 60,
      endsMinutesFromNow: OFFSET * 24 * 60 + 105,
    });
    await seedE2eFullDetailSentinels(seed.studioId, b.clientId, {
      probeLot: "SENTINELLOT-OTHER-ROW",
      reactionNote: "SENTINELREACTION-other",
      numbingNote: "SENTINELNUMBING-other",
      entryComment: "SENTINELCOMMENT-other",
    });
    await seedE2eTodayAppointment(seed, {
      clientId: b.clientId,
      startsMinutesFromNow: OFFSET * 24 * 60 + 180,
      endsMinutesFromNow: OFFSET * 24 * 60 + 225,
    });
    await loginAsOwner(page, seed);
    await page.goto(`/dashboard?day=${localDay(tz, OFFSET)}`);

    await test.step("22. each row loads its OWN details, never another row's", async () => {
      await openEveryVisit(visitRows(page));
      await ensureLastVisitDetailsOpen(page.getByTestId("dashboard-memory-toggle").first());
      await expect(page.getByTestId("dashboard-memory-full").first()).toContainText(
        SENTINELS.probeLot,
        { timeout: T },
      );
      await expect(page.getByTestId("dashboard-memory-full")).toHaveCount(1);
      const html = await page.getByTestId("dashboard-memory-full").first().innerHTML();
      expect(
        html.includes("SENTINELLOT-OTHER-ROW"),
        "the unopened row's chart was loaded too",
      ).toBe(false);
    });
  });
});

// ===========================================================================
// FAIL-SOFT — a rejected disclosure must not take the Dashboard with it.
// ===========================================================================
//
// The server action returns its own refusals, so a failure INSIDE the server
// already arrives as `{ status: "unavailable" }`. This covers the other class:
// the browser-side INVOCATION rejecting — dropped connection, undecodable
// response, a deployment-id mismatch on a tab left open across a deploy. The
// action's own try/catch runs on the server and cannot see any of those.
//
// Without containment React re-throws out of the transition and it reaches the
// route error boundary, replacing the whole Dashboard because one OPTIONAL
// per-row read failed.

test.describe("a rejected disclosure fails to its own line", () => {
  test("the Dashboard survives, the row says so, and its neighbour still works", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    const tz = await getStudioTimezone(seed.studioId);

    const a = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
      nextVisitNote: "Row A plan",
    });
    await seedE2eFullDetailSentinels(seed.studioId, a.clientId, {
      probeLot: "SENTINELLOT-ROW-A",
      reactionNote: "SENTINELREACTION-a",
      numbingNote: "SENTINELNUMBING-a",
      entryComment: "SENTINELCOMMENT-a",
    });
    await sql(`delete from public.appointments where studio_id = $1`, [seed.studioId]);
    const b = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
      nextVisitNote: "Row B plan",
    });
    await seedE2eFullDetailSentinels(seed.studioId, b.clientId, {
      probeLot: "SENTINELLOT-ROW-B",
      reactionNote: "SENTINELREACTION-b",
      numbingNote: "SENTINELNUMBING-b",
      entryComment: "SENTINELCOMMENT-b",
    });
    await sql(`delete from public.appointments where studio_id = $1`, [seed.studioId]);
    const apptA = await seedE2eTodayAppointment(seed, {
      clientId: a.clientId,
      startsMinutesFromNow: OFFSET * 24 * 60 + 60,
      endsMinutesFromNow: OFFSET * 24 * 60 + 105,
    });
    const apptB = await seedE2eTodayAppointment(seed, {
      clientId: b.clientId,
      startsMinutesFromNow: OFFSET * 24 * 60 + 180,
      endsMinutesFromNow: OFFSET * 24 * 60 + 225,
    });

    await loginAsOwner(page, seed);

    // Break BOTH rows' details requests (each is matched by its own appointment id). The details are a GET to
    // /dashboard/prep-memory, so aborting it reproduces a real transport failure: the server is never reached and the browser-side
    // fetch rejects. practitioner feedback (26 Nov): the details now load on first render, so the failure is installed BEFORE the
    // page loads.
    let aborted = 0;
    await page.route("**/dashboard/prep-memory**", async (route) => {
      const id = new URL(route.request().url()).searchParams.get("appointment_id");
      if (id === apptA.appointmentId || id === apptB.appointmentId) {
        aborted += 1;
        return route.abort("failed");
      }
      return route.fallback();
    });
    await page.goto(`/dashboard?day=${localDay(tz, OFFSET)}`);
    await openEveryVisit(visitRows(page));
    await expect(page.getByTestId("dashboard-memory-toggle").first()).toBeVisible({
      timeout: T,
    });

    await test.step("23. the row renders its OWN failure state", async () => {
      await ensureLastVisitDetailsOpen(page.getByTestId("dashboard-memory-toggle").first());
      await expect(
        page.getByTestId("dashboard-memory-unavailable").first(),
      ).toBeVisible({ timeout: T });
      expect(aborted, "the details request was never sent on to the server").toBeGreaterThan(0);
    });

    await test.step("24. the Dashboard did NOT hit the route error boundary", async () => {
      await expect(page.getByText("Something went wrong")).toHaveCount(0);
      // Still the day briefing, still on the same day.
      await expect(page.getByTestId("dashboard-next-day")).toBeVisible();
      expect(new URL(page.url()).searchParams.get("day")).toBe(localDay(tz, OFFSET));
    });

    await test.step("25. nothing else on the row or the page was disturbed", async () => {
      // The compact line, the plan note, and the other row's controls all
      // survive a failure that belongs to one disclosure.
      await expect(page.getByTestId("dashboard-memory-compact").first()).toBeVisible();
      await expect(page.getByTestId("dashboard-prep-remember").first()).toBeVisible();
      await expect(page.getByTestId("dashboard-memory-toggle")).toHaveCount(2);
    });

    await test.step("26. no clinical sentinel leaked from the failed requests", async () => {
      const html = await page.content();
      for (const sentinel of [
        "SENTINELLOT-ROW-A",
        "SENTINELLOT-ROW-B",
        "SENTINELREACTION-a",
        "SENTINELREACTION-b",
      ]) {
        expect(html.includes(sentinel), `${sentinel} present after a failed load`).toBe(
          false,
        );
      }
    });

    await test.step("27. the NEIGHBOURING row is still usable once transport recovers", async () => {
      await page.unroute("**/dashboard/prep-memory**");
      const toggleB = page.getByTestId("dashboard-memory-toggle").nth(1);
      await expect(page.getByTestId("dashboard-memory-unavailable")).toHaveCount(1);
      await expect(toggleB).toHaveAttribute("aria-expanded", "false");
      await ensureLastVisitDetailsOpen(toggleB);
      // Row A was opened in step 23 and its region still holds A's failure, so B's region is the second one.
      await expect(page.getByTestId("dashboard-memory-full")).toHaveCount(2);
      await expect(page.getByTestId("dashboard-memory-full").nth(1)).toContainText(
        "SENTINELLOT-ROW-B",
        { timeout: T },
      );
      // …and row A, untouched, still shows its own failure, unchanged by B recovering.
      await expect(
        page.getByTestId("dashboard-memory-unavailable").first(),
      ).toBeVisible();
      await expect(page.getByTestId("dashboard-memory-full").first()).not.toContainText("SENTINELLOT-ROW-A");
    });
  });
});

// ===========================================================================
// The plan note is SERVER-rendered, and only where it is visible.
// ===========================================================================

test.describe("the plan is limited to the immediate next appointment", () => {
  test("only the immediately following treatment receives the plan", async ({ page }) => {
    const seed = await seedE2eStudio();
    const tz = await getStudioTimezone(seed.studioId);
    const PLAN = "SENTINELPLAN-drop-one-energy-step";
    const { clientId } = await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
      nextVisitNote: PLAN,
    });
    await seedE2eTodayAppointment(seed, {
      clientId,
      startsMinutesFromNow: OFFSET * 24 * 60 + 60,
      endsMinutesFromNow: OFFSET * 24 * 60 + 105,
    });
    await loginAsOwner(page, seed);

    await test.step("28. a later appointment omits the plan, including its initial payload", async () => {
      const url = `/dashboard?day=${localDay(tz, OFFSET)}`;
      const response = await page.request.get(url);
      expect(response.ok()).toBe(true);
      expect(await response.text()).not.toContain(PLAN);
      await page.goto(url);
      const client = row(page, "Memory Client");
      await openVisit(client);
      await expect(client.getByTestId("dashboard-memory-toggle")).toBeVisible();
      await expect(client).not.toContainText(PLAN);
    });

    await test.step("29. the immediate appointment shows the plan once, including after expansion", async () => {
      await page.goto("/dashboard");
      const client = row(page, "Memory Client");
      await openVisit(client);
      await expect(client.getByTestId("dashboard-prep-remember")).toHaveText(`From last visit, for this visit ${PLAN}`);
      await ensureLastVisitDetailsOpen(client.getByRole("button", { name: /^Last visit details for / }));
      await expect(client.getByTestId("dashboard-memory-full")).toContainText("Synchro");
      await expect(client.getByTestId("dashboard-memory-full")).not.toContainText(PLAN);
      await expect(client.getByText(PLAN, { exact: false })).toHaveCount(1);
    });
  });
});

test.describe("Today never says 'no history' beside a proven treatment", () => {
  test("a client the prep loader proves has history is not called new", async ({
    page,
  }) => {
    const seed = await seedE2eStudio();
    await seedE2eDashboardMemoryClient(seed, {
      cautionNote: "Avoid the jawline",
      nextVisitNote: "Lower the energy one step",
    });
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { level: 2, name: "Today", exact: true }),
    ).toBeVisible({ timeout: T });

    await test.step("30. the two statements never appear together on one row", async () => {
      const row = page.locator("li").filter({ hasText: "Memory Client" }).first();
      const saysNew = await row
        .getByText("New client · No charted history yet")
        .count();
      const showsTreatment = await row
        .getByTestId("dashboard-memory-compact")
        .count();
      // Whatever the two authorities each concluded, the row must never carry
      // both at once.
      expect(
        saysNew === 0 || showsTreatment === 0,
        "row asserted 'New client' beside a proven last treatment",
      ).toBe(true);
    });
  });
});
