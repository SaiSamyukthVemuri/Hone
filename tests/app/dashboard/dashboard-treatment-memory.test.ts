import { describe, expect, it } from "vitest";
import {  readFileSync } from "node:fs";
import { join } from "node:path";
import { compactSummary } from "@/lib/dashboard/today-treatment-summary";
import type { AppointmentPrepMemory } from "@/lib/sessions/appointment-prep-memory";
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const MEMORY_UI = read("app/(app)/dashboard/dashboard-treatment-memory.tsx");
const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const MEMORY_UI_CODE = codeOnly(MEMORY_UI);
const DASH = read("app/(app)/dashboard/page.tsx");
function memory(over: Partial<AppointmentPrepMemory> = {}): AppointmentPrepMemory {
  return {
    sessionId: "s-1",
    startedAt: "2026-01-10T10:00:00Z",
    modality: "electrolysis",
    areaHeadline: "Chin",
    totalMinutes: 30,
    totalHairs: 120,
    areas: [],
    notes: {
      general: [],
      forNextVisit: null,
      cautions: [],
      additional: [],
      responses: [],
      hasAny: false,
    },
    blocklessNote: null,
    supersededByEmptySession: false,
    ...over,
  };
}
describe("compact summary — missing history is absent, never a fake zero", () => {
  it("names the visit: date, modality, areas, minutes", () => {
    const s = compactSummary(memory());
    expect(s).toMatch(/2026/);
    expect(s).toContain("electrolysis");
    expect(s).toContain("Chin");
    expect(s).toContain("30 min");
  });
  it("omits minutes entirely when they were never recorded", () => {
    const s = compactSummary(memory({ totalMinutes: null }));
    expect(s).not.toMatch(/min/);
    expect(s).not.toMatch(/\b0\b/);
  });
  it("DISTINGUISHES a recorded zero from an absent value", () => {
    expect(compactSummary(memory({ totalMinutes: 0 }))).toContain("0 min");
    expect(compactSummary(memory({ totalMinutes: null }))).not.toContain("min");
  });
  it("omits an unrecorded area headline rather than inventing one", () => {
    const s = compactSummary(memory({ areaHeadline: null }));
    expect(s).not.toContain("Chin");
    expect(s).not.toMatch(/undefined|null|Not recorded/);
  });
  it("survives an unparseable date truthfully", () => {
    expect(compactSummary(memory({ startedAt: "not-a-date" }))).toContain(
      "Date not recorded",
    );
  });
  it("never emits empty separators when several fields are absent", () => {
    const s = compactSummary(
      memory({ areaHeadline: null, totalMinutes: null, modality: "" }),
    );
    expect(s).not.toMatch(/·\s*·/);
    expect(s.trim()).not.toMatch(/·\s*$/);
  });
});
describe("D1: the disclosure never navigates away from the Dashboard", () => {
  function rowBodyLink(): string {
    const opening = /<(\w*Link)\n\s+href=\{`\/calendar\/\$\{appt\.id\}`\}/.exec(
      DASH,
    );
    expect(opening, "the row-body calendar link must exist").not.toBeNull();
    const open = opening!.index;
    const closeTag = `</${opening![1]}>`;
    const close = DASH.indexOf(closeTag, open);
    expect(close).toBeGreaterThan(open);
    return DASH.slice(open, close + closeTag.length);
  }
  function rowBodyLinkChildren(): string {
    const span = rowBodyLink();
    const endOfOpenTag = span.indexOf(">\n");
    expect(endOfOpenTag, "the opening tag must terminate").toBeGreaterThan(-1);
    return span.slice(endOfOpenTag + 1);
  }
  it("the row body still opens the appointment — nothing was removed", () => {
    expect(rowBodyLink()).toMatch(/href=\{`\/calendar\/\$\{appt\.id\}`\}/);
  });
  it("NO interactive element is left inside the row-body link", () => {
    const children = rowBodyLinkChildren();
    expect(children).toContain("Open appointment for {clientLabel}");
    expect(children, "no nested link").not.toMatch(/<(?:\w*Link|a)\b/);
    expect(children, "no nested button").not.toMatch(/<button\b/);
    expect(children, "no click handler inside the link body").not.toMatch(
      /onClick/,
    );
    for (const component of [
      "DashboardTreatmentMemory", // owns the disclosure <button>
      "AppointmentCheckoutCell", // owns the checkout control
      "PilotFeedbackPrompt", // mailto anchors
      "DashboardTodoList", // rows of links
      "NeedsAttentionSection", // grouped rows of links
    ]) {
      expect(
        children,
        `<${component}> renders a control and must not sit inside the row link`,
      ).not.toContain(`<${component}`);
    }
  });
  it("the toggle does not fake a fix with stopPropagation", () => {
    expect(MEMORY_UI_CODE).not.toMatch(/stopPropagation|preventDefault/);
  });
});
