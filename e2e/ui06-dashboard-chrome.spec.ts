import { test, expect, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { seedE2eStudio, seedE2eDashboardMemoryClient, sql } from "./helpers/seed";
import { loginAsOwner } from "./helpers/flows";
import { ensureLastVisitDetailsOpen } from "./helpers/last-visit-details";
import { openEveryVisit, visitRows } from "./helpers/today-row";

// UI-06 — the flattened memory cards, proved at three widths.
//
// The source proof pins the vocabulary (one label, one border token, one row
// treatment, no depth-4 box). What it CANNOT show is the thing the slice is
// actually for: that removing per-row boxes did not cost scanning, and that a
// flatter composition still reads as distinct sections on a phone.
//
// So this asserts the rendered result: rows are separated by a real painted
// divider rather than by nothing, the page never scrolls sideways, and the
// section labels remain visible at every width.
//
// NOT claimed: that it looks good. Automation cannot judge that; the visual
// critique is in the PR body.

const WIDTHS = [
  { name: "phone", width: 390, height: 844 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "laptop", width: 1440, height: 900 },
] as const;

/**
 * The shared memory seed creates exactly ONE treated area, so a divider test
 * guarded on "at least two rows" could never run — and on the first pass it
 * SKIPPED, silently taking the slice's central claim with it. A visibly
 * skipped assertion is better than a falsely passing one, but it still proved
 * nothing about whether flattening cost scanning.
 *
 * So a second area is seeded here rather than in the shared helper, which
 * other specs depend on. Mirrors the helper's own inserts with a different
 * area and side.
 */
async function addSecondArea(studioId: string, clientId: string): Promise<void> {
  const rows = await sql<{ id: string }>(
    `select s.id from public.sessions s
      where s.client_id = $1 and s.studio_id = $2
      order by s.started_at desc limit 1`,
    [clientId, studioId],
  );
  const sessionId = rows[0]?.id;
  if (!sessionId) throw new Error("fixture: no prior session to attach a second area to");

  const blockId = randomUUID();
  await sql(
    `insert into public.session_blocks
       (id, studio_id, session_id, sort_order, primary_area, side, mode, apilus_modality,
        energy_level, minutes_performed, machine_frequency, probe_label,
        caution_for_next_session, caution_note)
     values ($1,$2,$3,2,'Chin','right','thermolysis','Synchro',
        7, 15, '27.12 MHz', 'Ballet · Gold · Two-piece · F3 Short', false, null)`,
    [blockId, studioId, sessionId],
  );
  await sql(
    `insert into public.session_block_areas (id, studio_id, session_block_id, area, laterality, display_order)
     values ($1,$2,$3,'Chin','right',0)`,
    [randomUUID(), studioId, blockId],
  );
  await sql(
    `insert into public.electrolysis_entries
       (id, session_id, block_id, area, areas, mode, energy_level, minutes_performed,
        machine_frequency, hairs_treated)
     values ($1,$2,$3,'Chin',array['Chin']::text[],'thermo',7,15,'27.12 MHz',30)`,
    [randomUUID(), sessionId, blockId],
  );
}

async function openDashboardMemory(page: Page) {
  const seed = await seedE2eStudio();
  // A caution note is required by the seed helper, and it is also what makes
  // the BLUE callout render — the surface whose fourth label spelling this
  // slice reconciled. Seeding without one would have proved the flattening on
  // a card missing the very region under test.
  const { clientId } = await seedE2eDashboardMemoryClient(seed, {
    cautionNote: "E2E caution: watch the upper lip for reactive erythema.",
    nextVisitNote: "E2E next visit: drop to 3.5s dwell if reaction persists.",
  });
  await addSecondArea(seed.studioId, clientId);
  await loginAsOwner(page, seed);
  await page.goto("/dashboard");
  await openEveryVisit(visitRows(page));
  const toggle = page.getByTestId("dashboard-memory-toggle").first();
  if (await toggle.count()) await ensureLastVisitDetailsOpen(toggle);
  return seed;
}

/**
 * WHAT GROUPS THE OPENED CARD NOW.
 *
 * "Last visit details" opens ONE card per treated area: the area name is the heading and the settings, outcome and
 * notes for that area sit under it (components/dashboard-prior-treatment.tsx). The old three section captions
 * ("Areas treated", "Last session notes", "What happened") no longer exist on this surface, so the grouping claim now
 * rests on the area headings. They are read from the card itself rather than named here, so the proof follows the
 * seeded areas and cannot be satisfied by a fixed string that the card no longer needs.
 *
 * The paint oracle below is unchanged: a heading counts only when it is displayed, painted (opacity on it or any
 * ancestor), boxed, and has non-transparent text. The page's other heading-like text ("Last treatment" summary line,
 * the toggle) is deliberately NOT a heading in this report, so it can never stand in for an area.
 */
const AREA_HEADING = '[data-testid="prep-area-label"]';

/** The exact texts of the area headings in the opened card, in order. */
async function areaHeadings(card: Locator): Promise<string[]> {
  return card.locator(AREA_HEADING).evaluateAll((els) => els.map((e) => (e.textContent ?? "").trim()));
}

/**
 * Every label-signature element in the card, with exact text and real visibility.
 *
 * WHAT "VISIBLE" HAD TO BECOME, AND WHY IT TOOK THREE PASSES
 * ----------------------------------------------------------
 * Pass 1 counted matches, so a hidden label was satisfied by a visible
 * distractor. Pass 2 added display / visibility / geometry. Codex then found
 * pass 2 still green under `opacity: 0` and `text-transparent`: both leave the
 * element displayed, visible, and fully boxed, while painting nothing at all.
 *
 * MEASURED in Chromium on this card rather than assumed — both readings
 * changed the implementation:
 *
 *   normal label            color oklch(0.556 0 0)  opacity 1  checkVisibility true
 *   color: transparent      color rgba(0, 0, 0, 0)  opacity 1  checkVisibility TRUE
 *   .text-transparent       color rgba(0, 0, 0, 0)  opacity 1  checkVisibility TRUE
 *   self    opacity: 0      color oklch(0.556 0 0)  opacity 0  checkVisibility false
 *   ANCESTOR opacity: 0     color oklch(0.556 0 0)  opacity 1  checkVisibility false
 *
 * 1. Reading `getComputedStyle(el).opacity` is NOT sufficient. Opacity is not
 *    inherited as a computed value, so an ancestor at `opacity: 0` leaves the
 *    label itself computing `1` while nothing is painted. The element-local
 *    read — the obvious fix, and the one literally suggested — would have
 *    closed the self case and left the ancestor case open.
 *    `checkVisibility({ opacityProperty: true })` returns false for BOTH.
 * 2. `checkVisibility` is blind to transparent TEXT: it reports true for
 *    `color: transparent`. So the colour alpha must be checked separately.
 *    Note the two colour syntaxes above — the healthy value is `oklch(...)`,
 *    not `rgb(...)`, so an alpha parser that only understood `rgba()` would
 *    read every real label as opaque by accident and every transparent one
 *    correctly, which looks like it works.
 *
 * Hence the conjunction below. None of the three legs is redundant: each
 * catches a regression the other two report as visible.
 */
async function labelReport(
  card: Locator,
): Promise<Array<{ text: string; visible: boolean; reason: string; w: number; h: number }>> {
  return card.evaluate((root: Element) => {
    // Alpha out of any CSS colour syntax Chromium may emit. Handles the modern
    // slash form (`oklch(0.5 0 0 / 0.4)`), the legacy comma form
    // (`rgba(0, 0, 0, 0)`), the `transparent` keyword, and percentage alphas.
    const alphaOf = (colour: string): number => {
      const s = colour.trim().toLowerCase();
      if (s === "transparent") return 0;
      const slash = s.match(/\/\s*([0-9.]+%?)\s*\)$/);
      if (slash) {
        const raw = slash[1];
        return raw.endsWith("%") ? parseFloat(raw) / 100 : parseFloat(raw);
      }
      const fn = s.match(/^[a-z]+\(([^)]*)\)$/);
      if (fn) {
        const parts = fn[1].split(",").map((x) => x.trim());
        if (parts.length === 4) {
          const raw = parts[3];
          return raw.endsWith("%") ? parseFloat(raw) / 100 : parseFloat(raw);
        }
      }
      return 1;
    };

    return Array.from(
      root.querySelectorAll('[data-testid="prep-area-label"]'),
    ).map((el) => {
      const e = el as HTMLElement;
      const cs = getComputedStyle(e);
      const r = e.getBoundingClientRect();

      // Asserted, not feature-detected into a silent fallback. A fallback path
      // that never executes is unproved code; if this ever disappears the
      // proof must fail loudly rather than quietly weaken its own oracle.
      const supported = typeof e.checkVisibility === "function";
      const painted = supported
        ? e.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
            contentVisibilityAuto: true,
          })
        : false;

      const alpha = alphaOf(cs.color);
      const boxed = r.width > 0 && r.height > 0;

      const why: string[] = [];
      if (!supported) why.push("checkVisibility UNSUPPORTED");
      if (!painted) why.push(`unpainted (display ${cs.display}, visibility ${cs.visibility}, own opacity ${cs.opacity})`);
      if (!boxed) why.push(`zero box ${Math.round(r.width)}x${Math.round(r.height)}`);
      if (alpha === 0) why.push(`transparent text (${cs.color})`);

      return {
        text: (e.textContent ?? "").trim(),
        visible: supported && painted && boxed && alpha > 0,
        reason: why.join("; "),
        w: r.width,
        h: r.height,
      };
    });
  });
}

/** Which required labels are absent or invisible. Empty array = the claim holds. */
function missingRequired(
  report: Array<{ text: string; visible: boolean; reason?: string }>,
  required: readonly string[],
): string[] {
  const out: string[] = [];
  for (const want of required) {
    const exact = report.filter(
      (r) => r.text.toLowerCase() === want.toLowerCase(),
    );
    if (exact.length === 0) out.push(`${want}: ABSENT`);
    else if (!exact.some((r) => r.visible)) {
      const why = exact.map((r) => r.reason).filter(Boolean).join(" | ");
      out.push(`${want}: present but NOT PAINTED${why ? ` — ${why}` : ""}`);
    }
  }
  return out;
}

for (const vp of WIDTHS) {
  test.describe(`UI-06 at ${vp.name} (${vp.width}px)`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("no horizontal overflow after flattening", async ({ page }) => {
      await openDashboardMemory(page);
      // WAIT FOR THE SUBJECT BEFORE MEASURING IT. `openDashboardMemory` clicks
      // the disclosure and returns while its server action is still in flight.
      // Without this the width was read off the loading shell — and that was
      // not a theoretical risk. Instrumenting this exact line recorded
      //
      //     PROBE phone / tablet / laptop:  cardVisible=false  rows=0
      //
      // at all three viewports while the assertion still PASSED. The two
      // sibling tests in this block already waited; this one was the outlier.
      const card = page.getByTestId("appointment-prep-memory").first();
      await expect(card).toBeVisible({ timeout: 20_000 });
      const seededRows = page.getByTestId("prep-setup-area");
      await expect(seededRows.first()).toBeVisible({ timeout: 20_000 });
      expect(
        await seededRows.count(),
        "fixture must seed two areas so the flattened rows are actually on screen",
      ).toBeGreaterThanOrEqual(2);

      // TWO MEASUREMENTS, because the document-level one CANNOT FAIL HERE and
      // on its own is a proof that cannot report the defect it names.
      //
      // Measured: injecting a live 3000px-wide child into the card moved
      // `documentElement.scrollWidth - clientWidth` by exactly 0 at all three
      // viewports. The dashboard roster that WRAPS this card
      // (app/(app)/dashboard/page.tsx — `<ul class="… overflow-hidden">`)
      // absorbs any width silently, so page-level scroll can never observe a
      // row that does not fit. The regression this test exists to catch is
      // therefore CLIPPING, not page scroll: a flattened row too wide for its
      // container is hidden, not scrolled to.
      //
      // So assert both — the page still must not scroll sideways, AND nothing
      // in or around the card may be clipped horizontally. `clientWidth > 0`
      // skips inline boxes, whose scrollWidth and clientWidth are both 0.
      const result = await page.evaluate(() => {
        const doc =
          document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const subject = document.querySelector('[data-testid="appointment-prep-memory"]');
        const clipped: string[] = [];
        if (subject) {
          const nodes: Element[] = [subject, ...Array.from(subject.querySelectorAll("*"))];
          // Ancestors too: the element that actually clips is the roster list
          // outside this card, so walking only the subtree would miss it.
          let up = subject.parentElement;
          while (up && up !== document.body) {
            nodes.push(up);
            up = up.parentElement;
          }
          for (const el of nodes) {
            if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) {
              clipped.push(
                `${el.tagName}.${String(el.className).slice(0, 48)} ${el.scrollWidth}>${el.clientWidth}`,
              );
            }
          }
        }
        return { doc, clipped };
      });
      expect(result.doc, `${vp.name} scrolls sideways by ${result.doc}px`).toBeLessThanOrEqual(0);
      expect(
        result.clipped,
        `${vp.name} horizontally clipped: ${result.clipped.join(" | ")}`,
      ).toEqual([]);
    });

    test("flattened rows are still separated by a PAINTED divider", async ({ page }) => {
      await openDashboardMemory(page);
      const rows = page.getByTestId("prep-setup-area");
      await expect(rows.first()).toBeVisible({ timeout: 20_000 });
      // ASSERTED, not skipped. Two areas are seeded above precisely so this
      // claim always runs; fewer than two now means the FIXTURE broke, which
      // must fail rather than quietly excuse the assertion.
      expect(
        await rows.count(),
        "fixture must seed two areas so separation is observable",
      ).toBeGreaterThanOrEqual(2);

      // Asserting the COMPUTED border, not the class: a tokened divider that
      // failed to resolve would still carry `divide-line` in the class list
      // while painting nothing, and scanning would be gone.
      //
      // EDGE-AGNOSTIC, and that correction matters. The first version measured
      // `borderTopWidth` on the second row and failed with 0 at every width —
      // which I nearly read as "the flattening removed the separation". It had
      // not: Tailwind v4's `divide-y` compiles to
      //   .divide-y > :not(:last-child) { border-bottom-width: 1px }
      // so the separator lives on the BOTTOM of every row except the last, and
      // border-top is legitimately 0. Checking the compiled CSS rather than
      // trusting the assertion stopped me changing working code.
      //
      // So this asks the real question — is there a painted horizontal rule
      // BETWEEN two rows — and accepts it on either edge, which also means the
      // test survives Tailwind changing which edge it uses.
      const painted = await rows.first().evaluate((el) => {
        const row = el as HTMLElement;
        const next = row.nextElementSibling as HTMLElement | null;
        const read = (e: HTMLElement) => {
          const cs = getComputedStyle(e);
          return {
            top: parseFloat(cs.borderTopWidth || "0"),
            bottom: parseFloat(cs.borderBottomWidth || "0"),
            topColour: cs.borderTopColor,
            bottomColour: cs.borderBottomColor,
          };
        };
        return { first: read(row), second: next ? read(next) : null };
      });
      expect(painted.second, "needs a second row to separate from").not.toBeNull();

      const bottomOfFirst = painted.first.bottom;
      const topOfSecond = painted.second!.top;
      expect(
        Math.max(bottomOfFirst, topOfSecond),
        `no painted rule between rows (bottom=${bottomOfFirst}, top=${topOfSecond})`,
      ).toBeGreaterThan(0);

      const colour = bottomOfFirst > 0 ? painted.first.bottomColour : painted.second!.topColour;
      expect(colour).not.toBe("rgba(0, 0, 0, 0)");
      expect(colour).not.toBe("transparent");
    });

    test("sections stay distinguishable — each area has its own painted heading, with its settings and the notes under it", async ({
      page,
    }) => {
      await openDashboardMemory(page);
      const card = page.getByTestId("appointment-prep-memory").first();
      await expect(card).toBeVisible({ timeout: 20_000 });

      // Opened ONCE: the card is on screen after a single activation of "Last visit details".
      await expect(page.getByTestId("dashboard-memory-toggle").first()).toHaveAttribute("aria-expanded", "true");

      // EACH AREA HEADING, INDEPENDENTLY, BY EXACT TEXT, AND PAINTED.
      const headings = await areaHeadings(card);
      expect(headings.length, "fixture seeds two areas, so the card must show two headings").toBeGreaterThanOrEqual(2);
      expect(new Set(headings).size, "each area has its own distinct heading").toBe(headings.length);
      const report = await labelReport(card);
      const missing = missingRequired(report, headings);
      expect(
        missing,
        `area headings not satisfied: ${missing.join(" | ")} — saw: ${report.map((r) => `"${r.text}"${r.visible ? "" : "(hidden)"}`).join(", ")}`,
      ).toEqual([]);

      // Every area row carries its own settings or outcome text under the heading, not a bare title.
      const rows = page.getByTestId("prep-setup-area");
      expect(await rows.count()).toBe(headings.length);
      for (let i = 0; i < headings.length; i++) {
        const row = rows.nth(i);
        await expect(row.getByTestId("prep-area-label")).toHaveText(headings[i]);
        const text = (await row.innerText()).replace(headings[i], "").trim();
        expect(text.length, `"${headings[i]}" must show its settings or outcome under the heading`).toBeGreaterThan(0);
      }

      // The caution the practitioner left sits under its area, in the same card. (The plan for the NEXT visit is
      // deliberately not in this card; it is the "For this visit" line on the row.)
      await expect(card.getByTestId("prep-note-item").first()).toContainText("watch the upper lip for reactive erythema");

      // The one-line summary is not a heading and must not be counted as one.
      expect(report.map((r) => r.text.toLowerCase())).not.toContain("last treatment");

      // Rows must retain real height — flattening should not have produced zero-height or overlapping rows.
      const h = await rows.first().evaluate((el) => (el as HTMLElement).offsetHeight);
      expect(h, "flattened row collapsed").toBeGreaterThan(16);
    });
  });
}

test.describe("UI-06 motion", () => {
  test("in the memory cards only the controls answer; the clinical text never moves", async ({ page }) => {
    await openDashboardMemory(page);
    const card = page.getByTestId("appointment-prep-memory").first();
    await expect(card).toBeVisible({ timeout: 20_000 });

    // find-animation-opportunities rejected every candidate on this surface:
    // server-rendered branches have no client state change to bridge, and list
    // staggers would delay clinical data on a many-times-daily surface. Links,
    // buttons and section headings do ease their own hover and press
    // (DESIGN.md contract 8); everything else here must stay still.
    const moving = await card.evaluate((root) => {
      const all = [root, ...Array.from(root.querySelectorAll("*"))].filter(
        (el) => !el.closest('a[href], button, summary, [role="button"], [role="tab"], label'),
      );
      return all.filter((el) => {
        const cs = getComputedStyle(el as HTMLElement);
        const dur = (cs.transitionDuration || "0s")
          .split(",")
          .some((d) => parseFloat(d) > 0);
        const anim = cs.animationName !== "none" && cs.animationName !== "";
        return dur || anim;
      }).length;
    });
    expect(moving, `${moving} element(s) in the card animate`).toBe(0);
  });
});

test.describe("UI-06 label proof: negative control", () => {
  /**
   * FOUR ways to unpaint a label, each of which an earlier version of this
   * proof reported as visible.
   *
   * `display: none` was the first control. Codex then showed it was not
   * discriminating enough: `opacity: 0` and `text-transparent` both leave the
   * element displayed, visible and fully boxed, so the proof stayed green
   * while the practitioner saw nothing. The ancestor case is included
   * separately and deliberately — it is the one an element-local
   * `getComputedStyle(el).opacity` check cannot see, because opacity is not
   * inherited as a computed value and the label keeps computing `1`.
   *
   * The ancestor mutation wraps the label in a NEW single-purpose element
   * rather than dimming its real parent, so the affected subtree is exactly
   * one label and "red for that label only" stays provable rather than being
   * an artifact of which siblings happened to share a container.
   */
  /**
   * `mustSay` / `mustNotSay` pin WHICH LEG of the oracle fires, not merely
   * that the mutation was noticed. Without them the control proves only that
   * something went red, and a future refactor could delete the leg that
   * actually matters while the control stayed green on a coincidental catch.
   *
   * MEASURED reasons, one per mutation:
   *   display          unpainted (display none, ...); zero box 0x0
   *   self-opacity     unpainted (display block, ..., own opacity 0)
   *   ancestor-opacity unpainted (display block, ..., own opacity 1)
   *   transparent-text transparent text (rgba(0, 0, 0, 0))
   *
   * The last two rows are the whole argument for this repair's shape:
   *   - the ancestor case is caught with the label's OWN opacity still 1, so
   *     an element-local `getComputedStyle(el).opacity` check would MISS it;
   *   - the transparent case is caught WITHOUT "unpainted" appearing at all,
   *     so `checkVisibility` is blind to it and the colour-alpha leg is
   *     genuinely load-bearing rather than defensive padding.
   */
  const MUTATIONS = [
    { name: "display:none", kind: "display", mustSay: ["unpainted", "display none"], mustNotSay: [] },
    {
      name: "opacity:0 on the label itself",
      kind: "self-opacity",
      mustSay: ["unpainted", "own opacity 0"],
      mustNotSay: [],
    },
    {
      name: "opacity:0 on an ANCESTOR (label still computes opacity 1)",
      kind: "ancestor-opacity",
      // "own opacity 1" is the discriminating half: it proves this case is
      // caught DESPITE the element-local read looking healthy.
      mustSay: ["unpainted", "own opacity 1"],
      mustNotSay: [],
    },
    {
      name: "text-transparent (painted box, unpainted glyphs)",
      kind: "transparent-text",
      mustSay: ["transparent text"],
      // checkVisibility reports this element as visible, so if "unpainted"
      // ever appears here the mutation has stopped exercising the alpha leg.
      mustNotSay: ["unpainted"],
    },
  ] as const;

  test("each way of unpainting ONE required label turns the proof RED, and only for that label", async ({
    page,
  }) => {
    await openDashboardMemory(page);
    const card = page.getByTestId("appointment-prep-memory").first();
    await expect(card).toBeVisible({ timeout: 20_000 });

    // The control unpaints the FIRST area heading and proves the proof goes red for it alone; the other areas stay green.
    const headings = await areaHeadings(card);
    expect(headings.length).toBeGreaterThanOrEqual(2);
    const TARGET_TEXT = headings[0];
    const TARGET = TARGET_TEXT.toLowerCase();
    const OTHERS = headings.slice(1);

    for (const mutation of MUTATIONS) {
      // Baseline holds before every mutation — which also proves the PREVIOUS
      // iteration's restore actually reverted, rather than leaving the card
      // progressively dismantled and the later cases passing for free.
      expect(
        missingRequired(await labelReport(card), headings),
        `baseline must hold before "${mutation.name}"`,
      ).toEqual([]);

      const applied = await card.evaluate(
        (root: Element, args: { kind: string; text: string }) => {
          const kind = args.kind;
          const el = Array.from(root.querySelectorAll('[data-testid="prep-area-label"]')).find(
            (e) => (e.textContent ?? "").trim() === args.text,
          ) as HTMLElement | undefined;
          if (!el) return null;
          if (kind === "display") el.style.display = "none";
          else if (kind === "self-opacity") el.style.opacity = "0";
          else if (kind === "transparent-text") el.classList.add("text-transparent");
          else if (kind === "ancestor-opacity") {
            const wrap = document.createElement("div");
            wrap.setAttribute("data-e2e-dim-wrapper", "1");
            wrap.style.opacity = "0";
            el.parentElement?.insertBefore(wrap, el);
            wrap.appendChild(el);
          }
          const cs = getComputedStyle(el);
          return {
            text: (el.textContent ?? "").trim(),
            // Recorded so the ancestor case is demonstrably the ancestor case:
            // the label's OWN opacity must still read 1 here.
            ownOpacity: cs.opacity,
            ownColour: cs.color,
          };
        },
        { kind: mutation.kind, text: TARGET_TEXT },
      );
      expect(applied, `fixture: the label to unpaint must exist (${mutation.name})`).toBeTruthy();
      expect(applied!.text).toBe(TARGET_TEXT);

      if (mutation.kind === "ancestor-opacity") {
        // The distinguishing fact. If this ever reads "0" the mutation stopped
        // exercising the ancestor path and the case silently became a
        // duplicate of the self-opacity one.
        expect(
          applied!.ownOpacity,
          "ancestor case must leave the label's OWN computed opacity at 1",
        ).toBe("1");
      }
      if (mutation.kind === "transparent-text") {
        // Likewise: proves the class resolved in the compiled bundle rather
        // than being a no-op that made the test pass by accident.
        expect(
          applied!.ownColour,
          "text-transparent must actually resolve to a zero-alpha colour",
        ).toBe("rgba(0, 0, 0, 0)");
      }

      const after = missingRequired(await labelReport(card), headings);

      // RED, and specifically about the label that was unpainted...
      expect(
        after.some((m) => m.startsWith(TARGET_TEXT)),
        `"${mutation.name}" must be detected — saw: ${JSON.stringify(after)}`,
      ).toBe(true);
      // ...and NOT about the ones left alone, so the control is specific
      // rather than merely failing.
      for (const other of OTHERS) expect(after.some((m) => m.startsWith(other))).toBe(false);

      // PRESENCE AND VISIBILITY ARE DIFFERENT THINGS, which is the whole
      // subject of this repair and which I conflated once inside it: none of
      // these four mutations REMOVES the element, so its text is still in the
      // report. My first control asserted the text had disappeared and failed
      // on correct behaviour. What changed is paintedness, so that is what is
      // asserted.
      const report = await labelReport(card);
      const byText = (t: string) => report.find((r) => r.text.toLowerCase() === t);

      const target = byText(TARGET);
      expect(target, "the unpainted label is still in the DOM").toBeTruthy();
      expect(
        target!.visible,
        `but it must not count as visible — reason: ${target!.reason}`,
      ).toBe(false);
      // The reason must name the mechanism, so a future failure says WHICH leg
      // of the oracle fired rather than just "not visible".
      expect(target!.reason, `${mutation.name} must be explained`).not.toBe("");
      for (const phrase of mutation.mustSay) {
        expect(
          target!.reason,
          `"${mutation.name}" must be caught by the leg that says "${phrase}" — reason was: ${target!.reason}`,
        ).toContain(phrase);
      }
      for (const phrase of mutation.mustNotSay) {
        expect(
          target!.reason,
          `"${mutation.name}" must NOT be caught via "${phrase}" — that leg is blind to it, so this would mean the control stopped testing what it claims. Reason was: ${target!.reason}`,
        ).not.toContain(phrase);
      }

      for (const other of OTHERS) {
        expect(byText(other.toLowerCase())?.visible, `untouched heading "${other}" stays visible`).toBe(true);
      }
      // The summary line "Last treatment" is still on screen and must not rescue the unpainted heading.
      await expect(page.getByText("Last treatment", { exact: true }).first()).toBeVisible();

      // Restore, and let the next iteration's baseline assertion prove it.
      await card.evaluate((root: Element, args: { kind: string; text: string }) => {
        const kind = args.kind;
        const el = Array.from(root.querySelectorAll('[data-testid="prep-area-label"]')).find(
          (e) => (e.textContent ?? "").trim() === args.text,
        ) as HTMLElement | undefined;
        if (!el) return;
        if (kind === "display") el.style.display = "";
        else if (kind === "self-opacity") el.style.opacity = "";
        else if (kind === "transparent-text") el.classList.remove("text-transparent");
        else if (kind === "ancestor-opacity") {
          const wrap = el.closest("[data-e2e-dim-wrapper]") as HTMLElement | null;
          if (wrap?.parentElement) {
            wrap.parentElement.insertBefore(el, wrap);
            wrap.remove();
          }
        }
      }, { kind: mutation.kind, text: TARGET_TEXT });
    }

    // And the card is intact at the end, so the loop left nothing behind.
    expect(
      missingRequired(await labelReport(card), headings),
      "all mutations must be reverted",
    ).toEqual([]);
  });
});
