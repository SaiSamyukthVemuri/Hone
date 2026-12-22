import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/link", () => ({
  default: (p: { href: string; className?: string; children?: unknown }) =>
    createElement("a", { href: p.href, className: p.className }, p.children as never),
  useLinkStatus: () => ({ pending: false }),
}));
const { VisitSummary } = await import("@/app/(app)/clients/[id]/_profile/VisitSummary");
type Props = Parameters<typeof VisitSummary>[0];
const base: Props = {
  clientId: "c1",
  lastVisit: null,
  lastChartedAt: null,
  lastChartedSessionId: null,
  next: null,
  chartedSessions: 0,
  timezone: "America/Toronto",
  timeFormat: "12h",
};
const html = (over: Partial<Props> = {}) => renderToStaticMarkup(createElement(VisitSummary, { ...base, ...over }));
const cell = (out: string, id: string) => out.split(`data-testid="${id}"`)[1]!.split("</div>")[0]!;
describe("three distinct values, none replacing another", () => {
  it("shows Last visit, Last charted treatment and Next appointment as separate, labelled values", () => {
    const out = html({
      lastVisit: { kind: "appointment", id: "a9", at: "2026-10-30T15:00:00Z" },
      lastChartedAt: "2026-10-20T15:00:00Z",
      lastChartedSessionId: "s1",
      next: { id: "a10", at: "2026-11-12T15:00:00Z" },
    });
    expect(cell(out, "profile-last-visit")).toContain("Oct 30, 2026");
    expect(cell(out, "profile-last-charted-treatment")).toContain("Oct 20, 2026");
    expect(cell(out, "profile-next-appointment")).toContain("Nov 12, 2026");
    expect(cell(out, "profile-last-visit")).not.toContain("Oct 20");
  });
});
describe("the next visit reads first, and a tile that opens somewhere is one target", () => {
  const out = html({ lastVisit: { kind: "appointment", id: "a9", at: "2026-10-30T15:00:00Z" }, next: { id: "a10", at: "2026-11-12T15:00:00Z" }, chartedSessions: 2 });
  const classes = (id: string) => out.match(new RegExp(`data-testid="${id}" class="([^"]*)"`))![1]!;
  it("puts Next appointment before Last visit", () => {
    expect(out.indexOf("profile-next-appointment")).toBeLessThan(out.indexOf("profile-last-visit"));
  });
  it("covers the whole tile with its link, and gives a tile with nothing to open no hover", () => {
    for (const id of ["profile-next-appointment", "profile-last-visit"]) {
      expect(cell(out, id)).toContain("after:inset-0");
      expect(classes(id)).toContain("cursor-pointer");
    }
    for (const id of ["profile-last-charted-treatment", "profile-charted-sessions"]) {
      expect(cell(out, id)).not.toContain("<a ");
      expect(classes(id)).not.toContain("cursor-pointer");
    }
  });
  it("links each tile to the visit it names, with the date alone as the link's name", () => {
    expect(cell(out, "profile-next-appointment")).toContain('href="/calendar/a10"');
    expect(cell(out, "profile-last-visit")).toContain('href="/calendar/a9"');
    const link = cell(out, "profile-last-visit").match(/<a [^>]*>(.*?)<\/a>/)![0];
    expect([...link.matchAll(/>([^<>]+)</g)].map((m) => m[1]).join("")).toBe("Oct 30, 2026");
  });
});
describe("the fourth cell counts charted sessions", () => {
  it("shows the count from treatment intelligence", () => {
    expect(cell(html({ chartedSessions: 13 }), "profile-charted-sessions")).toContain(">13<");
  });
  it("a failed intelligence read says Unavailable, never 0", () => {
    const out = cell(html({ chartedSessions: 0, chartedSessionsUnavailable: true }), "profile-charted-sessions");
    expect(out).toContain("Unavailable");
    expect(out).not.toContain(">0<");
  });
  it("the page passes the intelligence count and its unavailable flag", () => {
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect(page).toMatch(/chartedSessions=\{treatmentIntelligence\.overall\.chartedSessions\}/);
    expect(page).toMatch(/chartedSessionsUnavailable=\{intelligenceUnavailable\}/);
  });
});
describe("an unavailable charted-treatment read is not an empty one", () => {
  it("failed read: Last charted treatment says Unavailable, never Not recorded; the other values are unaffected", () => {
    const out = html({ lastChartedUnavailable: true, next: { id: "a10", at: "2026-11-12T15:00:00Z" } });
    expect(cell(out, "profile-last-charted-treatment")).toContain("Unavailable");
    expect(cell(out, "profile-last-charted-treatment")).not.toContain("Not recorded");
    expect(out.split('data-testid="profile-last-visit"')[1]!.split("profile-last-charted")[0]).toContain("No visit recorded in Hone");
    expect(cell(out, "profile-next-appointment")).toContain("Nov 12, 2026");
  });
  it("the page passes the clinical-history flag", () => {
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect(page).toMatch(/lastChartedUnavailable=\{clinicalHistoryUnavailable\}/);
  });
});
describe("dates are STUDIO time, not the viewer's clock", () => {
  it("23:30 Toronto on Oct 30 is Oct 31 in UTC, and renders as Oct 30 in Toronto but Oct 31 in Tokyo", () => {
    const at = "2026-10-31T03:30:00Z";
    const toronto = html({ lastVisit: { kind: "session", id: "s1", at }, timezone: "America/Toronto" });
    const tokyo = html({ lastVisit: { kind: "session", id: "s1", at }, timezone: "Asia/Tokyo" });
    expect(cell(toronto, "profile-last-visit")).toContain("Oct 30, 2026");
    expect(toronto.split('data-testid="profile-last-visit"')[1]!.split("profile-last-charted")[0]).toContain("11:30 PM");
    expect(cell(tokyo, "profile-last-visit")).toContain("Oct 31, 2026");
  });
});
describe("the page wires the visits read once, for the shared header on every tab, and nothing is written", () => {
  it("one bounded read, ungated (the stats sit above the tabs), one shared instant", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect((page.match(/getOverviewVisitAppointments\(/g) ?? []).length).toBe(1);
    expect(page).not.toMatch(/\?\s*getOverviewVisitAppointments\(/);
    expect(page.indexOf("<VisitSummary")).toBeLessThan(page.indexOf("<ProfileTabBar"));
    expect(page).toContain("const visitNowMs = Date.now();");
    const src = readFileSync("lib/clients/profile-appointments.ts", "utf8");
    expect(src).not.toMatch(/\.(insert|update|delete|upsert|rpc)\(/);
    expect((src.match(/\.limit\(1\)/g) ?? []).length).toBe(2);
  });
});
