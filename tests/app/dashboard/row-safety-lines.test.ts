import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RowSafetyLines } from "@/app/(app)/dashboard/row-safety-lines";
import { CLINICAL_UNAVAILABLE_HEADLINE } from "@/components/clinical-unavailable-notice";
import { DASHBOARD_WITH_ROWS } from "./helpers/dashboard-source";
const html = (p: { pinnedNotes?: { id: string; text: string }[] | null; unavailable?: boolean; caution?: string | null }) =>
  renderToStaticMarkup(createElement(RowSafetyLines, { pinnedNotes: p.pinnedNotes ?? null, unavailable: p.unavailable ?? false, caution: p.caution ?? null }));
describe("RowSafetyLines", () => {
  it("a failed Before-Today read renders the unavailable marker, in the profile's own words", () => {
    const out = html({ unavailable: true });
    expect(out).toContain('data-testid="today-row-unavailable"');
    expect(out).toContain(CLINICAL_UNAVAILABLE_HEADLINE);
    expect(out).not.toContain("today-row-caution");
  });
  it("an answered read renders no marker and, with no caution, no safety line at all (a silent absence is not a claim)", () => {
    const out = html({});
    expect(out).toBe("");
  });
  it("the caution line is rendered in full with its text, and only when there is one", () => {
    const text = "Avoid the jawline and keep the energy low on the upper lip for the whole visit, per the last session";
    const out = html({ caution: text });
    expect(out).toContain('data-testid="today-row-caution"');
    expect(out).toContain(`Caution: ${text}`);
    expect(out).toContain("whitespace-pre-wrap break-words");
    expect(out).not.toContain("today-row-unavailable");
  });
  it("allergies are written out, not only flagged, and only when there are some", () => {
    const out = renderToStaticMarkup(createElement(RowSafetyLines, { pinnedNotes: null, unavailable: true, allergies: "Latex and nickel", caution: null }));
    expect(out).toContain("Allergies: Latex and nickel");
    expect(out).not.toMatch(/truncate|line-clamp/);
    expect(html({})).not.toContain("Allergies");
  });
  it("every pinned note is rendered in full, newest first, wrapped (never truncated)", () => {
    const long = "park at the rear entrance and bring the shorter cable for the second appointment of the day";
    const out = html({ pinnedNotes: [{ id: "a", text: long }, { id: "b", text: "second" }] });
    expect(out).toContain(long);
    expect(out.indexOf(long)).toBeLessThan(out.indexOf("second"));
    expect(out).toContain("Pinned");
    expect(out).not.toMatch(/truncate|line-clamp/);
  });
  it("an empty pinned list renders nothing", () => {
    expect(html({ pinnedNotes: [] })).toBe("");
  });
});
describe("compact row layout pins (OPS 1308: full-width visit information)", () => {
  const page = DASHBOARD_WITH_ROWS;
  const row = page.slice(page.indexOf("function AppointmentRow("), page.indexOf("function AppointmentStatusPill("));
  const actionsFile = readFileSync("app/(app)/dashboard/visit-actions.tsx", "utf8");
  it("the visit body takes the space its actions leave, and a line of its own when there is little", () => {
    expect(row).toMatch(/data-testid="today-row-summary" className="flex min-w-0 flex-wrap items-start/);
    expect(row).toMatch(/data-testid="today-row-body" className=\{cx\("[^"]*min-w-0[^"]*", VISIT_BODY_WIDTH\)\}/);
    expect(actionsFile).toMatch(/VISIT_BODY_WIDTH = "grow basis-\[clamp\([^"]*100%\)\]"/);
  });
  it("the details follow the closed part, and the order read aloud is visit, pinned notes, actions, details", () => {
    const places = ['data-testid="today-row-body"', "<DashboardQuickPin", "<VisitActionRow", 'testId="today-row-details"', ">Upcoming session<"].map((part) => row.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });
  it("on a phone the actions start at the text column (mobile-ux pins every action's left edge to the body's)", () => {
    expect(actionsFile).toMatch(/VISIT_ACTIONS_PLACE = "[^"]*pl-\[clamp\([^"]*,5\.75rem\)\]/);
    expect(row).not.toMatch(/order-2 ml-auto/);
  });
  it("the intake pill sits on the name line, ahead of the service line", () => {
    expect(row.indexOf("<IntakePill")).toBeGreaterThan(row.indexOf("{nextAction.chip && ("));
    expect(row.indexOf("<IntakePill")).toBeLessThan(row.indexOf("{serviceName && <span>{serviceName}</span>}"));
  });
  it("pinned notes and details are indented to the text column (80px time cell + 12px gap)", () => {
    expect(actionsFile).toMatch(/UNDER_VISIT_TEXT = "pl-\[clamp\([^"]*,5\.75rem\)\]"/);
    expect(row).toMatch(/w-20 flex-none/);
    expect(row).toMatch(/pt-2 sm:pl-\[5\.75rem\]/);
  });
});
