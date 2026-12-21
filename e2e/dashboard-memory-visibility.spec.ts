import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eDashboardMemoryClient, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { ensureLastVisitDetailsOpen } from "./helpers/last-visit-details";

// Dashboard memory visibility (Chloe production feedback) — real browser, real
// local stack.
//
// REPRODUCED DEFECT. The Today appointment card clipped the two lines Chloe
// reads before a client sits down, twice over: a 70-character JS cap on the
// Remember note AND Tailwind's `truncate` (overflow:hidden; text-overflow:
// ellipsis; white-space:nowrap) on BOTH that line and the latest-settings line.
// At 390px the usable text column is ~246px, so the CSS clamp bit at roughly
// 30-35 characters — long before the 70-character cap. The full text was
// already in the payload; only the render threw it away.
//
// These specs assert the rendered text at iPhone width, not the source: the
// note must appear IN FULL, wrap onto multiple lines, and never overlap the
// row's action controls.

const T = 20_000;

// Deliberately long, multi-line, and containing an unbroken token — the three
// things that could break the layout once the clamp is removed. Clinical
// wording only; no client name, nothing from the reporter's screenshots.
const LONG_NOTE_LINE_1 =
  "Upper lip: drop to energy level 8 next visit and re-check tolerance after the first pass.";
const LONG_NOTE_LINE_2 = "Numbing applied 30 minutes ahead; client preferred shorter passes.";
const LONG_NOTE = `${LONG_NOTE_LINE_1}\n${LONG_NOTE_LINE_2}`;

async function openDashboard(page: Page) {
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible({ timeout: T });
}

function rememberLine(page: Page) {
  return page.getByTestId("dashboard-prep-remember").first();
}

// The combined Today card labels the watch line "Caution:" and the plan note
// "Remember:" — the old card collapsed both into one "Remember:" line, which is
// exactly the duplication the combined workflow removed.
function cautionLine(page: Page) {
  return page.locator("span").filter({ hasText: /^Caution: / }).first();
}

function setupLine(page: Page) {
  return page.getByTestId("prep-setup-area").first();
}

test.describe("iPhone profile", () => {
  // ENGINE NOTE: iPhone dimensions on the Chromium engine (the repo E2E engine),
  // not real iOS Safari/WebKit.
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("the Remember note and latest-settings line show in FULL at 390px", async ({ page }) => {
    const seed = await seedE2eStudio();
    // Seed the PLAN note: it is what the card labels "Remember:".
    await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
      nextVisitNote: LONG_NOTE,
    });
    await loginAsOwner(page, seed);
    await openDashboard(page);

    await test.step("the WHOLE note is rendered — no ellipsis, nothing dropped", async () => {
      const text = await rememberLine(page).innerText();
      expect(text).toContain(LONG_NOTE_LINE_1);
      expect(text).toContain(LONG_NOTE_LINE_2);
      expect(text).not.toContain("…");
      // Longer than the old 70-character cap, so a regression is unmissable.
      expect(text.length).toBeGreaterThan(70);
    });

    await test.step("it WRAPS instead of being clipped to one line", async () => {
      const el = rememberLine(page);
      const metrics = await el.evaluate((node) => {
        const cs = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return {
          whiteSpace: cs.whiteSpace,
          textOverflow: cs.textOverflow,
          overflow: cs.overflow,
          lineHeight: parseFloat(cs.lineHeight) || 16,
          height: rect.height,
          scrollWidth: node.scrollWidth,
          clientWidth: node.clientWidth,
        };
      });
      expect(metrics.whiteSpace).toBe("pre-wrap"); // intentional line breaks kept
      expect(metrics.textOverflow).not.toBe("ellipsis");
      expect(metrics.overflow).not.toBe("hidden");
      // Multiple visual lines: taller than a single line box.
      expect(metrics.height).toBeGreaterThan(metrics.lineHeight * 1.5);
      // Nothing is horizontally clipped inside the element.
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
    });

    await test.step("the latest-settings line is complete too", async () => {
      await ensureLastVisitDetailsOpen(page.getByTestId("dashboard-memory-toggle").first());
      await expect(setupLine(page)).toContainText("27.12 MHz");
      const text = await setupLine(page).innerText();
      expect(text).not.toContain("…");
      const metrics = await setupLine(page).evaluate((node) => ({
        textOverflow: getComputedStyle(node).textOverflow,
        scrollWidth: node.scrollWidth,
        clientWidth: node.clientWidth,
      }));
      expect(metrics.textOverflow).not.toBe("ellipsis");
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
    });

    await test.step("the page does not scroll sideways", async () => {
      const w = await page.evaluate(() => ({
        s: document.documentElement.scrollWidth,
        c: document.documentElement.clientWidth,
      }));
      expect(w.s, `no horizontal overflow (${w.s} vs ${w.c})`).toBeLessThanOrEqual(w.c);
    });

    await test.step("the long note never covers the row's action controls", async () => {
      const noteEl = rememberLine(page);
      const note = await noteEl.boundingBox();
      expect(note).not.toBeNull();
      // Only controls that are NOT ancestors of the note itself — the row is
      // wrapped in a Link that legitimately contains it.
      const overlaps = await noteEl.evaluate((el) => {
        const nb = el.getBoundingClientRect();
        const hits: string[] = [];
        document
          .querySelectorAll('ul li a[href^="/calendar/"], ul li button, ul li a[href*="/clients/"]')
          .forEach((node, i) => {
            if (node.contains(el)) return; // an ancestor of the note, not an overlap
            const b = node.getBoundingClientRect();
            if (b.width === 0 || b.height === 0) return;
            if (
              b.left < nb.right &&
              b.right > nb.left &&
              b.top < nb.bottom &&
              b.bottom > nb.top
            ) {
              hits.push(`${i}:${(node.textContent ?? "").trim().slice(0, 24)}`);
            }
          });
        return hits;
      });
      expect(overlaps, `controls overlapping the note: ${overlaps.join(", ")}`).toEqual([]);
    });
  });

  test("an unbroken token wraps rather than pushing the layout sideways", async ({ page }) => {
    const seed = await seedE2eStudio();
    await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
      nextVisitNote: `Lot ${"A".repeat(90)}`,
    });
    await loginAsOwner(page, seed);
    await openDashboard(page);

    const w = await page.evaluate(() => ({
      s: document.documentElement.scrollWidth,
      c: document.documentElement.clientWidth,
    }));
    expect(w.s, "an unbroken 90-character token must not widen the page").toBeLessThanOrEqual(w.c);
    const wordBreak = await rememberLine(page).evaluate(
      (node) => getComputedStyle(node).overflowWrap || getComputedStyle(node).wordWrap,
    );
    expect(wordBreak).toBe("break-word");
  });

  test("the no-history and no-note states are unchanged", async ({ page }) => {
    const seed = await seedE2eStudio();
    await seedE2eDashboardMemoryClient(seed, { cautionNote: null });
    await loginAsOwner(page, seed);
    await page.goto("/dashboard");
    // History exists (a charted block) but no watch/plan note was recorded.
    await expect(page.getByTestId("dashboard-memory-toggle").first()).toBeVisible({ timeout: T });
    await expect(page.getByTestId("dashboard-prep-remember")).toHaveCount(0);
    await expect(page.getByTestId("today-row-caution")).toHaveCount(0);
  });
});

test.describe("desktop is unaffected", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("the full note renders and keeps its hover title", async ({ page }) => {
    const seed = await seedE2eStudio();
    await seedE2eDashboardMemoryClient(seed, {
      cautionNote: null,
      nextVisitNote: LONG_NOTE,
    });
    await loginAsOwner(page, seed);
    await openDashboard(page);

    const el = rememberLine(page);
    await expect(el).toContainText(LONG_NOTE_LINE_1);
    await expect(el).toContainText(LONG_NOTE_LINE_2);
    await expect(el).toHaveAttribute("title", new RegExp(LONG_NOTE_LINE_1.slice(0, 30)));
  });
});

// ---------------------------------------------------------------------------
// The CAUTION line on the combined Today card.
// ---------------------------------------------------------------------------
// This used to be the "Daily Prep Brief" block: the brief re-rendered the same
// note a few hundred pixels lower under a different label, with its own
// 90-character cap. The brief is retired — the caution now renders ONCE, on the
// appointment's own card, labelled "Caution:" and visually distinct from the
// plan note. The full-text guarantees it proved are asserted here instead.
test.describe("the caution line at iPhone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("a caution renders in FULL, once, and never also as Remember", async ({ page }) => {
    const seed = await seedE2eStudio();
    await seedE2eDashboardMemoryClient(seed, { cautionNote: LONG_NOTE });
    await loginAsOwner(page, seed);
    await openDashboard(page);

    const line = cautionLine(page);
    await expect(line).toBeVisible({ timeout: T });
    const text = await line.innerText();

    await test.step("whole note present, no ellipsis, past the old 90-char cap", async () => {
      expect(text).toContain(LONG_NOTE_LINE_1);
      expect(text).toContain(LONG_NOTE_LINE_2);
      expect(text).not.toContain("…");
      expect(text.length).toBeGreaterThan(90);
    });

    await test.step("it appears exactly ONCE on the page", async () => {
      await expect(
        page.locator("span").filter({ hasText: /^Caution: / }),
      ).toHaveCount(1);
      // ...and the retired brief's second copy is gone entirely.
      await expect(
        page.getByRole("heading", { name: "Daily prep brief" }),
      ).toHaveCount(0);
      await expect(page.getByText("Caution noted:")).toHaveCount(0);
      // No plan note was recorded, so nothing claims one.
      await expect(
        page.getByTestId("dashboard-prep-remember"),
      ).toHaveCount(0);
    });

    await test.step("it wraps rather than being clipped", async () => {
      const m = await line.evaluate((node) => {
        const cs = getComputedStyle(node);
        return {
          whiteSpace: cs.whiteSpace,
          textOverflow: cs.textOverflow,
          overflow: cs.overflow,
          lineHeight: parseFloat(cs.lineHeight) || 16,
          height: node.getBoundingClientRect().height,
          scrollWidth: node.scrollWidth,
          clientWidth: node.clientWidth,
        };
      });
      expect(m.whiteSpace).toBe("pre-wrap");
      expect(m.textOverflow).not.toBe("ellipsis");
      expect(m.overflow).not.toBe("hidden");
      expect(m.height).toBeGreaterThan(m.lineHeight * 1.5);
      expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth + 1);
    });

    await test.step("the page still does not scroll sideways", async () => {
      const w = await page.evaluate(() => ({
        s: document.documentElement.scrollWidth,
        c: document.documentElement.clientWidth,
      }));
      expect(w.s, `no horizontal overflow (${w.s} vs ${w.c})`).toBeLessThanOrEqual(w.c);
    });
  });

  test("an unbroken token in the caution wraps rather than widening the page", async ({ page }) => {
    const seed = await seedE2eStudio();
    await seedE2eDashboardMemoryClient(seed, { cautionNote: `Lot ${"A".repeat(90)}` });
    await loginAsOwner(page, seed);
    await openDashboard(page);

    const line = cautionLine(page);
    await expect(line).toBeVisible({ timeout: T });
    expect(
      await line.evaluate((n) => getComputedStyle(n).overflowWrap || getComputedStyle(n).wordWrap),
    ).toBe("break-word");

    const w = await page.evaluate(() => ({
      s: document.documentElement.scrollWidth,
      c: document.documentElement.clientWidth,
    }));
    expect(w.s).toBeLessThanOrEqual(w.c);
  });
});

// PD-P7B-01: a second caution sits behind "+1 more caution" on the row. The
// row's appointment link covers the whole row, so the disclosure must open on
// a real click, and the rest of the row must still open the appointment.
for (const device of [
  { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, minHeight: 24 },
  { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, minHeight: 44 },
]) {
  test.describe(`more cautions on the Today row at ${device.viewport.width}px`, () => {
    test.use({ viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });

    test(`"+1 more caution" opens in place and the row still opens the visit`, async ({ page }) => {
      const seed = await seedE2eStudio();
      const { clientId, appointmentId } = await seedE2eDashboardMemoryClient(seed, { cautionNote: "Latex allergy" });
      const [prior] = await sql<{ id: string }>(
        `select id from public.sessions where studio_id = $1 and client_id = $2 limit 1`,
        [seed.studioId, clientId],
      );
      await sql(
        `insert into public.session_blocks
           (id, studio_id, session_id, sort_order, primary_area, side, mode, apilus_modality,
            energy_level, minutes_performed, machine_frequency, probe_label,
            caution_for_next_session, caution_note)
         values ($1,$2,$3,2,'Chin','left','thermolysis','Synchro',
            8, 10, '27.12 MHz', 'Ballet · Gold · Two-piece · F3 Short', true, 'Pacemaker')`,
        [randomUUID(), seed.studioId, prior.id],
      );
      await loginAsOwner(page, seed);
      await openDashboard(page);

      const more = page.getByTestId("today-row-more-cautions").first();
      const summary = more.locator("summary");
      const second = more.getByText("Caution: Left Chin: Pacemaker");
      await expect(summary).toHaveText("+1 more caution", { timeout: T });
      expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(device.minHeight);
      const before = page.url();

      if (device.hasTouch) await summary.tap();
      else await summary.click();
      await expect(more).toHaveAttribute("open", "");
      await expect(second).toBeVisible();

      await summary.focus();
      await page.keyboard.press("Enter");
      await expect(second).toBeHidden();
      await page.keyboard.press("Enter");
      await expect(second).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(page.url(), "opening the cautions never opens the appointment").toBe(before);

      const link = page.getByTestId("today-row-appointment-link").first();
      const box = (await link.boundingBox())!;
      await link.click({ position: { x: box.width - 4, y: box.height - 4 } });
      await expect(page).toHaveURL(new RegExp(`/calendar/${appointmentId}`), { timeout: T });
    });
  });
}
