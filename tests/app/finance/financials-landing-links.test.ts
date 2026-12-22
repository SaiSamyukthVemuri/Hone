import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { resolvePeriodRange, type ReportingPeriod } from "@/lib/booking/reporting-period";
import { addDays, formatLocalDateLabel } from "@/lib/booking/tz";
import { resolvePeriod } from "@/lib/business-analytics/period";
import { summarizeCalendar } from "@/lib/finance/financial-briefing-model";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, prefetch() {} }), usePathname: () => "/financials" }));
const { FinancialSpine } = await import("@/app/(app)/financials/financial-spine");

const TODAY = "2026-11-19";
function render(period: ReportingPeriod, todayLocal = TODAY) {
  const range = resolvePeriodRange(todayLocal, period);
  const html = renderToStaticMarkup(createElement(FinancialSpine, {
    briefing: {
      timezone: "America/Toronto", period, todayLocal, label: range.label,
      startLocal: range.startLocal, endLocalInclusive: addDays(range.endLocalExclusive, -1), endLocalExclusive: range.endLocalExclusive,
      calendar: summarizeCalendar([{ status: "completed", starts_at: "2026-11-19T15:00:00.000Z" }], new Date("2026-11-19T18:00:00.000Z")),
    },
  }));
  const panel = (title: string) => {
    const section = html.split("<section").find((s) => s.includes(`>${title}</h2>`)) ?? "";
    return { section, link: new URL((/href="([^"]+)"/.exec(section)?.[1] ?? "").replaceAll("&amp;", "&"), "https://example.test") };
  };
  return { html, went: panel("Where the completed work went"), money: panel("Money in this period") };
}

describe("the Financials landing sends each money question to the page that answers it", () => {
  it.each<ReportingPeriod>(["today", "week", "month"])("%s: no panel says Not supported yet, and no amount is printed", (period) => {
    const { html } = render(period);
    expect(html).not.toContain("Not supported yet");
    expect(html).not.toMatch(/\$\s?\d/);
  });

  it.each<[ReportingPeriod, string, string]>([
    ["today", TODAY, TODAY], ["week", TODAY, "2026-11-15"], ["month", TODAY, "2026-11-01"], ["month", "2026-11-30", "2026-11-01"],
  ])("%s on %s: both panels open Analytics for the days shown, from %s, and never ask it for a future day", (period, today, from) => {
    const { went, money } = render(period, today);
    for (const { link, section } of [went, money]) {
      expect(link.pathname).toBe("/financials/analytics");
      const q = Object.fromEntries(link.searchParams);
      expect(q).toEqual({ period: "custom", from, to: today });
      const resolved = resolvePeriod({ kind: q.period!, from: q.from, to: q.to, today });
      expect(resolved.ok && resolved.period.current).toMatchObject({ startLocal: from, lastLocal: today });
      expect(section).toContain(from === today ? `>${formatLocalDateLabel(today)}<` : `>${formatLocalDateLabel(from)} to ${formatLocalDateLabel(today)}<`);
    }
  });

  it.each<[ReportingPeriod, string]>([
    ["today", "Nov 19, 2026<"], ["week", "Nov 15, 2026 to Nov 21, 2026<"], ["month", "Nov 1, 2026 to Nov 30, 2026<"],
  ])("%s: the dates shown read as dates, %s, and one day is said once", (period, shown) => {
    const { html } = render(period);
    const text = html.replace(/<a [^>]*>/g, "<a>");
    expect(text).toContain(`<p class="text-sm text-fg">${shown}`);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("the completed work panel shows its count and promises nothing", () => {
    expect(render("week").html).not.toMatch(/not on this screen/);
  });

  it("the first panel lands on the part of Analytics that goes from service value to collected", () => {
    expect(render("month").went.link.hash).toBe("#ov-value");
    expect(render("month").money.link.hash).toBe("");
    expect(readFileSync("app/(app)/financials/analytics/overview-screen.tsx", "utf8")).toMatch(/id="ov-value"[\s\S]*title="From service value to collected"/);
  });
});
