import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/link", () => ({
  default: ({ href, children, prefetch: _prefetch, ...rest }: Record<string, unknown>) => createElement("a", { href: String(href), ...rest }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));

import { OwnerTiles, PractitionerTiles, type OwnerTilesProps } from "@/app/(app)/dashboard/dashboard-tiles";
import type { PeriodTiles } from "@/lib/dashboard/tile-figures";

const PERIOD: PeriodTiles = {
  collected: { value: 842500, changeBp: 1240, days: [100, 200, 300] },
  visits: { value: 61, changeBp: -300, days: [1, 2, 3] },
  collectedHref: "/financials/analytics?period=custom&from=2026-11-23&to=2026-12-22",
  visitsHref: "/financials/analytics?period=custom&from=2026-11-23&to=2026-12-22&series=visits",
};
const BOOKED = { minutes: 1830, days: ["Tue 22", "Wed 23", "Thu 24"].map((label, i) => ({ label, minutes: i * 600 })) };
const never = () => new Promise<never>(() => {});

async function html(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return new Response(stream).text();
}
const owner = (over: Partial<OwnerTilesProps> = {}) =>
  createElement(OwnerTiles, { mine: false, period: Promise.resolve(PERIOD), noNextBooking: Promise.resolve(14), booked: Promise.resolve(BOOKED), ...over });
const tile = (page: string, id: string) => new RegExp(`<(a|div)[^>]*data-testid="${id}"[\\s\\S]*?</\\1>`).exec(page)?.[0] ?? "";
const words = (s: string) => s.replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("owner tiles", () => {
  it("each figure opens its own detail", async () => {
    const page = await html(owner());
    expect(tile(page, "tile-collected")).toContain('href="/financials/analytics?period=custom&amp;from=2026-11-23&amp;to=2026-12-22"');
    expect(tile(page, "tile-visits")).toContain("series=visits");
    expect(tile(page, "tile-booked")).toContain('href="/calendar"');
    expect(tile(page, "tile-no-next-booking")).toContain('href="/financials/analytics#ov-nonext"');
    expect(words(tile(page, "tile-collected"))).toContain("$8,425");
    expect(words(tile(page, "tile-booked"))).toContain("30 h 30 min");
  });

  it("the no next booking link lands on a card Analytics really has", () => {
    expect(readFileSync("app/(app)/financials/analytics/overview-screen.tsx", "utf8")).toContain('id="ov-nonext"');
  });

  it("one unread figure says Not available, never zero, and the others still show", async () => {
    const page = await html(owner({ period: Promise.resolve(null) }));
    for (const id of ["tile-collected", "tile-visits"]) {
      expect(words(tile(page, id))).toContain("Not available");
      expect(words(tile(page, id))).not.toMatch(/\$0|\b0\b/);
    }
    expect(words(tile(page, "tile-no-next-booking"))).toContain("14");
    expect(words(tile(page, "tile-booked"))).toContain("30 h 30 min");
  });

  it("a real zero is a zero", async () => {
    const page = await html(owner({ noNextBooking: Promise.resolve(0) }));
    expect(words(tile(page, "tile-no-next-booking"))).toMatch(/\b0\b/);
    expect(words(tile(page, "tile-no-next-booking"))).not.toContain("Not available");
  });

  it("Mine labels every studio-wide figure as the studio's and booked time as the owner's own", async () => {
    const page = await html(owner({ mine: true }));
    for (const id of ["tile-collected", "tile-visits", "tile-no-next-booking"]) expect(words(tile(page, id)), id).toMatch(/^Studio: /);
    expect(words(tile(page, "tile-booked"))).toMatch(/^My booked time/);
  });

  it("while loading, four placeholders hold the space with no digits and no words", () => {
    const page = renderToStaticMarkup(createElement(OwnerTiles, { mine: false, period: never(), noNextBooking: never(), booked: never() }));
    expect((page.match(/data-metric-skeleton/g) ?? []).length).toBe(4);
    expect(words(page)).toBe("");
  });
});

describe("practitioner tiles", () => {
  const practitioner = (over = {}) =>
    createElement(PractitionerTiles, { booked: Promise.resolve(BOOKED), charting: Promise.resolve({ completedCount: 9, chartedWithin24hCount: 7 }), unfinished: Promise.resolve(2), ...over });

  it("shows only their own work: no money, no studio total, no Analytics link", async () => {
    const page = await html(practitioner());
    expect(words(page)).not.toMatch(/\$|Collected|Studio/);
    expect(page).not.toContain("/financials");
    expect(words(tile(page, "tile-charted"))).toContain("7 of 9");
    expect(tile(page, "tile-unfinished")).toContain('href="/dashboard/unfinished"');
  });

  it("no visits is not drawn as a failure, and a failed read is not drawn as no visits", async () => {
    expect(words(tile(await html(practitioner({ charting: Promise.resolve({ completedCount: 0, chartedWithin24hCount: 0 }) })), "tile-charted"))).toContain("No visits");
    expect(words(tile(await html(practitioner({ charting: Promise.resolve(null) })), "tile-charted"))).toContain("Not available");
  });
});

describe("the dashboard never loads the Books figures", () => {
  it("no dashboard file imports loadPracticeFinance", () => {
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const files = [...walk("app/(app)/dashboard"), ...walk("lib/dashboard")];
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toContain("loadPracticeFinance");
  });
});
