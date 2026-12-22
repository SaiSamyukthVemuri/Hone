import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const COARSE_SQUARE = /h-11 w-11 pointer-fine:h-9 pointer-fine:w-9/;
const COARSE_HEIGHT = /min-h-11 pointer-fine:min-h-0/;

describe("calendar controls meet the touch floor on a coarse pointer (MOB-03, UX-CAL-02)", () => {
  it("the touch-only + Book button is 44px, not 28px", () => {
    const src = read("app/(app)/calendar/DayColumn.tsx");
    expect(src).not.toMatch(/hidden h-7 min-w-7/);
    expect(src).toMatch(/hidden h-11 min-w-11/);
  });

  it("the phone day header's Today, previous and next reach 44px and stay compact on a fine pointer", () => {
    const src = read("app/(app)/calendar/CalendarMobileDayView.tsx");
    expect(src).not.toMatch(/flex h-9 w-9 items-center/);
    expect((src.match(new RegExp(COARSE_SQUARE.source, "g")) ?? []).length).toBe(1);
    expect((src.match(/className=\{`flex \$\{DAY_STEP\}/g) ?? []).length).toBe(2);
    expect(src).toMatch(/onClick=\{goToday\}\s*className="[^"]*min-h-11 pointer-fine:min-h-0/);
  });

  it("toolbar step links and text links reach 44px on a coarse pointer only", () => {
    const src = read("app/(app)/calendar/CalendarToolbar.tsx");
    expect(src).toMatch(COARSE_SQUARE);
    for (const testId of ["calendar-today", "calendar-upcoming", "calendar-review-assignments"]) {
      const block = src.slice(src.indexOf(`data-testid="${testId}"`), src.indexOf(`data-testid="${testId}"`) + 400);
      expect(block, testId).toMatch(COARSE_HEIGHT);
    }
  });
});

describe("charting chips and probe actions meet the touch floor (UX-CHART-02)", () => {
  it("the shared chip recipe carries the coarse-pointer floor", () => {
    const src = read("lib/sessions/charting-input-styles.ts");
    expect(src).toMatch(/CHIP_BASE =\s*"[^"]*min-h-11 pointer-fine:min-h-0/);
  });

  it("observation chips carry the same floor", () => {
    const src = read("app/(app)/clients/[id]/sessions/[sessionId]/simplified-entry-form.tsx");
    const chips = src.slice(src.indexOf("MERGED_OBSERVATION_CHIPS.map"), src.indexOf("<SelectedObservations"));
    expect((chips.match(new RegExp(COARSE_HEIGHT.source, "g")) ?? []).length).toBe(2);
  });

  it("probe Change, Clear and Done are at least 44 by 44 on a coarse pointer", () => {
    const src = read("components/probe-picker.tsx");
    for (const label of ["Change", "Clear", "Done"]) {
      const at = src.search(new RegExp(`\\n\\s+${label}\\n\\s+</button>`));
      expect(at, label).toBeGreaterThan(0);
      const tag = src.slice(src.lastIndexOf("<button", at), at);
      expect(tag, label).toMatch(/PROBE_ACTION/);
    }
    const recipe = src.slice(src.indexOf("const PROBE_ACTION = cx("), src.indexOf(");", src.indexOf("const PROBE_ACTION = cx(")));
    expect(recipe).toMatch(/CONTROL_MIN_TOUCH/);
    expect(recipe).toMatch(/min-w-11 [^"]*pointer-fine:min-w-0/);
  });
});

describe("Quick Book is a real modal dialog (UX-CAL-01)", () => {
  const src = () => read("app/(app)/calendar/QuickBookDrawer.tsx");

  it("moves focus into the panel on open and returns it to the opener on close", () => {
    expect(src()).toMatch(/openerRef\.current = document\.activeElement/);
    expect(src()).toMatch(/panelRef\.current\?\.focus\(\)/);
    expect(src()).toMatch(/opener\?\.focus\?\.\(\)/);
    expect(src()).toMatch(/ref=\{panelRef\}\s*tabIndex=\{-1\}/);
  });

  it("keeps Tab inside the panel", () => {
    expect(src()).toMatch(/e\.key === "Tab" && panelRef\.current/);
  });

  it("labels the client search, service and notes fields", () => {
    expect(src()).toMatch(/type="search"[\s\S]{0,120}aria-label="Find existing client"/);
    expect(src()).toMatch(/<select\s+aria-label="Service"/);
    expect(src()).toMatch(/<textarea\s+aria-label="Notes"/);
  });

  it("shows keyboard focus with the shared ring, not only a border colour", () => {
    expect(src()).not.toMatch(/outline-none placeholder:text-neutral-400 focus:border-neutral-900/);
    expect(src()).not.toMatch(/text-sm outline-none focus:border-neutral-900/);
  });

  it("announces the booking error", () => {
    expect(src()).toMatch(/role="alert"[^>]*>\s*\{error\}/);
  });
});

describe("small correctness fixes", () => {
  it("Getting started renders an arrow, not a backslash escape (UX-ONB-02)", () => {
    expect(read("app/(app)/getting-started/page.tsx")).not.toMatch(/\\u2192/);
  });

  it("the waitlist composer's error text uses a colour token that exists (DS-03)", () => {
    const src = read("components/waitlist/invite-composer.tsx");
    expect(src).not.toMatch(/text-danger(?![-\w])/);
    expect(src).toMatch(/text-danger-fg/);
    expect(read("app/globals.css")).toMatch(/--color-danger-fg:/);
  });

  it("the setup runbook names the page that holds the timezone (ONB-04)", () => {
    const doc = read("docs/20_NEW_STUDIO_SETUP_RUNBOOK.md");
    expect(doc).not.toMatch(/Settings -> Studio\*\*: confirm name, timezone/);
    expect(doc).toMatch(/Settings -> Booking -> Booking window\*\*: confirm the timezone/);
  });
});
