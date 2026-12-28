// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type AtRule } from "postcss";
import { describe, expect, it } from "vitest";
import { buttonClasses } from "@/components/ui/button";
import { SEGMENT_COMPACT, segmentClass } from "@/components/ui/segmented-control";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const COARSE_SQUARE = /h-11 w-11 pointer-fine:h-9 pointer-fine:w-9/;
const COARSE_HEIGHT = /min-h-11 pointer-fine:min-h-0/;
const TOUCH_FLOOR = /(?:^| )min-h-\[44px\](?: |$)/;
const ONLY_FINE_POINTERS_ARE_SMALLER = (classes: string) => classes.split(" ").filter((c) => /min-h-|(?:^|:)h-/.test(c) && c !== "min-h-[44px]").every((c) => c.startsWith("pointer-fine:"));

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
    expect(src).toContain('const TOOL = buttonClasses({ size: "sm" });');
    expect(buttonClasses({ size: "sm" })).toMatch(TOUCH_FLOOR);
    expect(ONLY_FINE_POINTERS_ARE_SMALLER(buttonClasses({ size: "sm" }))).toBe(true);
    for (const testId of ["calendar-today", "calendar-upcoming", "calendar-review-assignments"]) {
      const from = src.indexOf(`data-testid="${testId}"`);
      expect(src.slice(from, src.indexOf(">", from)), testId).toContain("className={TOOL}");
    }
  });
});

describe("the calendar's view, layout and sidebar controls meet it too", () => {
  it("Day, Week and Month reach 44px whether or not they are current", () => {
    expect(read("app/(app)/calendar/ViewToggle.tsx")).toMatch(/<SegmentedControl\s+kind="links"\s+compact\s+label="Calendar view"/);
    for (const current of [true, false]) {
      expect(segmentClass(current, SEGMENT_COMPACT)).toMatch(TOUCH_FLOOR);
      expect(ONLY_FINE_POINTERS_ARE_SMALLER(segmentClass(current, SEGMENT_COMPACT))).toBe(true);
    }
  });

  it("the calendars toggle and the week layout links reach 44px", () => {
    const sidebar = read("app/(app)/calendar/CalendarSidebar.tsx");
    const toggle = sidebar.slice(sidebar.indexOf('data-testid="calendar-sidebar-toggle"'));
    expect(toggle.slice(0, 400)).toContain('className={buttonClasses({ size: "sm", className: "gap-2" })}');
    expect(buttonClasses({ size: "sm", className: "gap-2" })).toMatch(TOUCH_FLOOR);
    expect(read("app/(app)/calendar/page.tsx")).toMatch(/<SegmentedControl\s+kind="links"\s+compact\s+label="Week layout"/);
  });
});

type ScopedRule = { media: string; selector: string; declarations: Record<string, string> };

function workspaceRules(): ScopedRule[] {
  const rules: ScopedRule[] = [];
  postcss.parse(read("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css")).walkRules((rule) => {
    const parent = rule.parent;
    const declarations: Record<string, string> = {};
    rule.walkDecls((d) => {
      declarations[d.prop] = d.value;
    });
    rules.push({ media: parent?.type === "atrule" ? (parent as AtRule).params : "", selector: rule.selector, declarations });
  });
  return rules;
}

function matching(node: Element, rules: ScopedRule[]): ScopedRule[] {
  return rules.filter((r) => node.matches(r.selector.replace(/:focus-visible/g, "").replace(/:global\(([^)]*)\)/g, "$1")));
}

describe("every Charting V11 control meets the touch floor and shows focus", () => {
  function chart(view: "new" | "classic", control: string): Element {
    document.body.innerHTML = `<div data-charting-view="${view}"><div class="page"><div class="editor">${control}</div></div></div>`;
    return document.querySelector("[data-control]")!;
  }
  const touch = () => workspaceRules().filter((r) => r.media === "(pointer: coarse)" && r.declarations["min-height"] === "2.75rem");
  const focus = () => workspaceRules().filter((r) => r.selector.includes(":focus-visible") && r.declarations.outline);

  it.each([
    ["an area", '<div data-region><button data-control class="text-xs">Chin</button></div>'],
    ["a side", '<div data-side-options><button data-control class="px-2 py-1 text-xs">Left</button></div>'],
    ["a machine setting", '<div data-focus-editor><div data-cell="mode"><button data-control>Blend</button></div></div>'],
    ["a menu", "<div data-focus-editor><select data-control></select></div>"],
    ["a reading field", '<div data-focus-editor><input data-control type="number"></div>'],
    ["a field with no type", "<div data-focus-editor><input data-control></div>"],
  ])("%s", (_name, control) => {
    expect(matching(chart("new", control), touch()).length).toBeGreaterThan(0);
    expect(matching(chart("new", control), focus()).length).toBeGreaterThan(0);
  });

  it("a small button is 44px wide too", () => {
    const rules = matching(chart("new", '<div data-pulse><div></div><div><button data-control>×</button></div></div>'), workspaceRules().filter((r) => r.media === "(pointer: coarse)"));
    expect(rules.some((r) => r.declarations["min-width"] === "2.75rem")).toBe(true);
  });

  it("the crumb back to the client reaches 44px by its padding", () => {
    document.body.innerHTML = `<div data-charting-view="new"><div class="page"><div class="header"><a id="crumb" href="/x">Back</a></div></div></div>`;
    const hit = matching(document.getElementById("crumb")!, workspaceRules().filter((r) => r.media === "(pointer: coarse)"));
    expect(hit.some((r) => r.declarations["padding-block"] === ".9375rem")).toBe(true);
  });

  it("checkboxes, radios and the hidden file input keep their size", () => {
    for (const type of ["checkbox", "radio", "file", "hidden"]) {
      expect(matching(chart("new", `<input data-control type="${type}">`), touch()), type).toEqual([]);
    }
  });

  it("the classic view and a fine pointer are unchanged", () => {
    expect(matching(chart("classic", "<button data-control>Edit</button>"), [...touch(), ...focus()])).toEqual([]);
  });
});

describe("charting chips and probe actions meet the touch floor (UX-CHART-02)", () => {
  it("the shared chip recipe carries the coarse-pointer floor", () => {
    const src = read("lib/sessions/charting-input-styles.ts");
    expect(src).toMatch(/CHIP_BASE =\s*"[^"]*min-h-11 pointer-fine:min-h-0/);
  });

  it.each(["simplified-entry-form.tsx", "block-setup-form.tsx"])("observation chips in %s carry the same floor", (file) => {
    const src = read(`app/(app)/clients/[id]/sessions/[sessionId]/${file}`);
    const from = src.indexOf("data-testid={`obs-chip-${c}`}");
    expect(from).toBeGreaterThan(0);
    const chip = src.slice(from, src.indexOf("</button>", from));
    expect((chip.match(new RegExp(COARSE_HEIGHT.source, "g")) ?? []).length).toBe(2);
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

  it("fields and client rows reach 44px on a coarse pointer", () => {
    const code = src();
    expect(code).toMatch(/FIELD_FLOOR_AND_RING = cx\("min-h-11 pointer-fine:min-h-0", FOCUS_RING\)/);
    const fields = code.match(/<(?:input|select|textarea)\b/g) ?? [];
    const checkboxes = code.match(/type="checkbox"/g) ?? [];
    expect((code.match(/, FIELD_FLOOR_AND_RING\)\}/g) ?? []).length).toBe(fields.length - checkboxes.length);
    const row = code.slice(code.indexOf("onClick={() => setSelectedClient(c)}"));
    expect(row.slice(0, 200)).toMatch(COARSE_HEIGHT);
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

  it("no screen colours an error with the token that does not exist", () => {
    const files = readdirSync(join(ROOT, "app"), { recursive: true, encoding: "utf8" }).map((f) => `app/${f}`)
      .concat(readdirSync(join(ROOT, "components"), { recursive: true, encoding: "utf8" }).map((f) => `components/${f}`))
      .filter((f) => f.endsWith(".tsx"));
    expect(files.filter((f) => /\btext-danger(?![-\w])/.test(read(f)))).toEqual([]);
  });

  it("the setup runbook names the page that holds the timezone (ONB-04)", () => {
    const doc = read("docs/20_NEW_STUDIO_SETUP_RUNBOOK.md");
    expect(doc).not.toMatch(/Settings -> Studio\*\*: confirm name, timezone/);
    expect(doc).toMatch(/Settings -> Booking -> Booking window\*\*: confirm the timezone/);
  });
});
