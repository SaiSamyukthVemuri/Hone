import { COMPOSED_DASHBOARD } from "../app/dashboard/helpers/composed-dashboard";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { PendingContainerLink } = await import(
  "@/components/pending-link"
);
const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const PENDING_LINK = "components/pending-link.tsx";
const src = read(PENDING_LINK);
const codeOnly = (source: string) =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
const code = codeOnly(src);
const spinnerSource = readFileSync(
  path.join(process.cwd(), "components/ui/spinner.tsx"),
  "utf8",
);
describe("UI-01 ships exactly one client boundary, in the right place", () => {
  it("stays a leaf island — next/link and two class helpers, nothing else", () => {
    const imports = [...code.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(imports)).toEqual(
      new Set(["next/link", "react", "./ui/control-base", "@/components/ui/spinner"]),
    );
  });
});
describe("PendingLink announces the request, never an outcome", () => {
  it("hides the decorative mark from assistive technology", () => {
    expect(code).toMatch(/data-link-pending="true"[\s\S]{0,120}aria-hidden="true"/);
  });
});
describe("the dashboard is wired to it, and nothing else was swept up", () => {
  const actionRow = read("app/(app)/dashboard/visit-actions.tsx");
  const dashboard = COMPOSED_DASHBOARD + "\n" + actionRow;
  const dash = codeOnly(dashboard);
  const QUERY_NAV = [
    "dashboard-prev-day",
    "dashboard-today",
    "dashboard-next-day",
  ];
  const SEGMENT_NAV = [
    "today-row-client-name",
    "today-next-action",
    "today-chart",
    "today-rebook",
    "today-open-client",
    "today-consultation-notes",
    "today-review-intake",
  ];
  it("uses PendingLink for each dashboard navigation control and the upcoming appointment", () => {
    expect(dash).toContain('href={`/calendar/${nextVisit.id}`} pendingLabel="Opening appointment…"');
    expect(dash.match(/<PendingLink\b/g) ?? []).toHaveLength(
      QUERY_NAV.length + SEGMENT_NAV.length + 1,
    );
    for (const testid of [...QUERY_NAV, ...SEGMENT_NAV]) {
      expect(dashboard).toMatch(
        new RegExp(`<PendingLink[\\s\\S]{0,600}${testid}`),
      );
    }
  });
  it("leaves every other Link on the page alone", () => {
    expect((dash.match(/<Link\b/g) ?? []).length).toBeGreaterThan(2);
    expect(dash).not.toMatch(
      /<Link\b[\s\S]{0,200}href=\{`\/calendar\/\$\{appt\.id\}`\}/,
    );
  });
});
describe("UI-01C: two forms, one mechanism", () => {
  it("exports exactly two forms, and both only READ Next's status", () => {
    expect(code.match(/^export function Pending/gm) ?? []).toHaveLength(2);
    expect(code.match(/useLinkStatus\(\)/g) ?? []).toHaveLength(2);
    expect(code).not.toContain("useState");
    expect(code).not.toContain("useEffect");
    expect(code).not.toContain("useTransition");
  });
  it("spells the acknowledgement vocabulary ONCE and shares it", () => {
    expect(code.match(/animate-spin/g) ?? []).toHaveLength(0);
    expect(code.match(/spinnerClasses/g) ?? []).toHaveLength(2);
    expect(spinnerSource.match(/animate-spin/g) ?? []).toHaveLength(1);
    expect(code.match(/role="status"/g) ?? []).toHaveLength(1);
    expect(code.match(/data-link-pending="true"/g) ?? []).toHaveLength(2);
  });
  it("does NOT reach for display: contents", () => {
    expect(code).not.toMatch(/display:\s*contents/);
    expect(code).not.toMatch(/["' ]contents["' ]/);
  });
});
describe("UI-01C: PendingContainerLink adds nothing to the layout", () => {
  const atRest = renderToStaticMarkup(
    createElement(
      PendingContainerLink,
      { href: "/calendar/1", className: "flex min-w-0 gap-4" } as never,
      createElement("div", { key: "a", "data-cell": "time" }, "09:00"),
      createElement("div", { key: "b", "data-cell": "text" }, "Client"),
    ),
  );
  it("renders the caller's children as the anchor's OWN children", () => {
    expect(atRest).toMatch(
      /<a[^>]*>\s*<div data-cell="time">09:00<\/div>\s*<div data-cell="text">Client<\/div>/,
    );
  });
  it("owns `relative` and leaves the caller's layout classes intact", () => {
    expect(atRest).toMatch(/class="relative flex min-w-0 gap-4"/);
  });
  it("every class it adds compiles to position:absolute", async () => {
    const [{ default: postcss }, { default: tw }] = await Promise.all([
      import("postcss"),
      import("@tailwindcss/postcss"),
    ]);
    const base = path.resolve(__dirname, "../../");
    const input = [
      '@import "tailwindcss" source(none);',
      '@source inline("sr-only absolute relative inset-0");',
    ].join("\n");
    const { css } = await postcss([tw({ base })]).process(input, {
      from: path.join(base, "__pending-probe.css"),
    });
    const rule = (selector: string) => {
      const m = new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`).exec(css);
      expect(m, `${selector} must compile`).not.toBeNull();
      return m![1];
    };
    expect(rule(".sr-only")).toMatch(/position:\s*absolute/);
    expect(rule(".absolute")).toMatch(/position:\s*absolute/);
    expect(rule(".relative")).toMatch(/position:\s*relative/);
    expect(rule(".relative")).not.toMatch(/\b(top|left|right|bottom|inset)\s*:/);
  });
});
describe("UI-01C: the row body and the calendar toolbar are wired to it", () => {
    const dash = codeOnly(COMPOSED_DASHBOARD);
  const toolbarSrc = read("app/(app)/calendar/CalendarToolbar.tsx");
  const toggleSrc = read("app/(app)/calendar/ViewToggle.tsx");
  const toolbar = codeOnly(toolbarSrc);
  const toggle = codeOnly(toggleSrc);
  it("the appointment row body uses the container form, once (plus the owner's Practice capacity link, HON-109)", () => {
    expect(dash.match(/<PendingContainerLink\b/g) ?? []).toHaveLength(2);
    expect(dash.match(/<PendingContainerLink[\s\S]{0,120}href=\{`\/calendar\//g) ?? []).toHaveLength(1);
    expect(dash).toMatch(
      /<PendingContainerLink[\s\S]{0,300}href=\{`\/calendar\/\$\{appt\.id\}`\}/,
    );
    expect(dash).toContain('data-testid="today-row-appointment-link"');
    expect(dash).toMatch(/\{appt\.client \? \(\s*<PendingLink\s+href=\{`\/clients\/\$\{appt\.client\.id\}`\}\s+prefetch=\{false\}/);
    expect(dash).toContain('pendingLabel="Opening appointment…"');
  });
  it("every calendar toolbar control that navigates is a PendingLink", () => {
    expect(toolbar.match(/<PendingLink\b/g) ?? []).toHaveLength(5);
    expect(toggle.match(/<PendingLink\b/g) ?? []).toHaveLength(1);
    for (const testid of [
      "calendar-today",
      "calendar-prev",
      "calendar-next",
      "calendar-upcoming",
      "calendar-review-assignments",
    ]) {
      expect(toolbarSrc).toMatch(
        new RegExp(`<PendingLink[\\s\\S]{0,400}${testid}`),
      );
    }
    expect(toggle).toMatch(/data-testid=\{`calendar-view-\$\{tab\.value\}`\}/);
  });
  it("no plain next/link navigation is left behind in either file", () => {
    for (const source of [toolbar, toggle]) {
      expect(source).not.toMatch(/<Link\b/);
      expect(source).not.toMatch(/from "next\/link"/);
    }
  });
  it("neither file became a client component", () => {
    for (const source of [toolbarSrc, toggleSrc]) {
      expect(source).not.toMatch(/^"use client"/);
    }
  });
});
