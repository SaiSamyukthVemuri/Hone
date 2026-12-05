import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RosterScopeToggle } from "@/app/(app)/dashboard/roster-scope-toggle";

// HON-48 B1: the "Mine / Everyone" switch. Server-rendered links (like the day navigation), so the choice is in the URL, Back works
// and no client state exists. The current choice is marked for assistive technology, not by colour alone.

const html = (scope: "mine" | "everyone") =>
  renderToStaticMarkup(createElement(RosterScopeToggle, { scope, mineHref: "/dashboard?who=mine", everyoneHref: "/dashboard" }));

describe("RosterScopeToggle", () => {
  it("offers both choices as links to their own URLs", () => {
    const out = html("mine");
    expect(out).toContain('href="/dashboard?who=mine"');
    expect(out).toContain('href="/dashboard"');
    expect(out).toContain(">Mine<");
    expect(out).toContain(">Everyone<");
  });

  it("marks the current choice with aria-current, and only that one", () => {
    const mine = html("mine");
    expect(mine.match(/aria-current="page"/g)).toHaveLength(1);
    expect(mine).toMatch(/data-scope="mine"[^>]*aria-current="page"|aria-current="page"[^>]*data-scope="mine"/);
    const everyone = html("everyone");
    expect(everyone.match(/aria-current="page"/g)).toHaveLength(1);
    expect(everyone).toMatch(/data-scope="everyone"[^>]*aria-current="page"|aria-current="page"[^>]*data-scope="everyone"/);
  });

  it("is labelled as a group, and each link has a touch-sized target", () => {
    const out = html("everyone");
    expect(out).toContain('aria-label="Show appointments for"');
    expect(out.match(/min-h-\[44px\]/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe("the switch acknowledges a tap at once (Codex P2 on #1964)", () => {
  it("each choice is a PendingLink: a query-only navigation gets no route loading state, so the control itself shows pending", () => {
    const src = readFileSync("app/(app)/dashboard/roster-scope-toggle.tsx", "utf8");
    expect(src).toMatch(/import \{ PendingLink \} from "@\/components\/pending-link"/);
    expect(src).toMatch(/<PendingLink\b/);
    expect(src).not.toMatch(/<Link\b/);
  });
});

describe("dashboard wiring", () => {
  it("Booked time uses the same choice: each appointment's practitioner and the scope's selection (Codex P2 on #1964)", () => {
    const strip = page.slice(page.indexOf("<SummaryStrip"), page.indexOf("/>", page.indexOf("selection:")));
    expect(strip).toContain("selection: rosterInsightSelection(rosterScope, practitioner.id)");
    expect(strip).not.toMatch(/practitioner_id: null/);
  });

  it("Needs attention's records follow the choice: the follow-up assistant is read for the viewer's own visits on Mine", () => {
    expect(page).toMatch(/getMissingRecordsAssistant\(studio\.id, renderNow\.toISOString\(\), \{ practitionerId: practitionerFilterForScope\(rosterScope, practitioner\.id\) \}\)/);
  });

  it("every streaming boundary is keyed by the scope too, so switching never keeps a stale boundary (Codex P2 on #1964)", () => {
    const keys = [...page.matchAll(/key=\{`([^`]*)`\}/g)].map((m) => m[1]).filter((k) => k.includes("${selectedDayLocal}"));
    expect(keys.length).toBeGreaterThanOrEqual(4);
    for (const k of keys) expect(k, k).toContain("${rosterScope}");
  });

  const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");

  it("resolves the scope from the role and the URL, and filters the roster before anything reads it", () => {
    expect(page).toMatch(/resolveRosterScope\(sp\.who, \{ isOwner \}\)/);
    expect(page).toMatch(/filterByRosterScope\(\s*dayAppointments\.filter\(/);
  });

  it("the roster query itself is unchanged: studio and day only (the filter is presentation, never a wider read)", () => {
    const roster = page.slice(page.indexOf('timed("dashboard.roster"'), page.indexOf("if (apptErr)"));
    expect(roster).toContain('.eq("studio_id", studio.id)');
    expect(roster).not.toMatch(/practitioner_id/);
  });

  it("passes the scope to the unfinished-visits line and keeps it on day navigation", () => {
    expect(page).toMatch(/<UnfinishedVisitsNote[^>]*practitionerId=\{practitionerFilterForScope\(rosterScope, practitioner\.id\)\}/);
    const dayLinks = [...page.matchAll(/dashboardDayHref\(\{[\s\S]*?\}\)/g)].map((m) => m[0]);
    expect(dayLinks.length).toBeGreaterThan(0);
    for (const l of dayLinks) expect(l, l).toMatch(/who: whoParam/);
  });
});
