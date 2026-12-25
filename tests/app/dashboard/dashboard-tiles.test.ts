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

import { OwnerTiles, PractitionerTiles, type OwnerTilesProps, type PractitionerTilesProps } from "@/app/(app)/dashboard/dashboard-tiles";
import type { OpenTime } from "@/lib/dashboard/open-time";
import type { DaysAhead, TodayTile } from "@/lib/dashboard/tile-figures";

const NOW = new Date("2026-11-19T18:00:00Z");
const CLOCK = { now: NOW, timezone: "America/Toronto", timeFormat: "12h" as const };
const DAYS = ["Thu 19", "Fri 20", "Sat 21", "Sun 22", "Mon 23", "Tue 24", "Wed 25"];
const bars = (...minutes: number[]) => DAYS.map((label, i) => ({ label, date: `2026-11-${19 + i}`, works: true, minutes: minutes[i] ?? 0 }));
const today = (over: Partial<TodayTile> = {}): TodayTile => ({ total: 8, completed: 4, remaining: 3, noShows: 1, toFinish: 0, ...over });
const AHEAD: DaysAhead = {
  today: today(),
  next: { id: "appt-9", startsAt: "2026-11-19T18:25:00Z", service: "Electrolysis", minutes: 45 },
  hours: { minutes: 1830, days: bars(330, 600, 0, 0, 300, 300, 300) },
};
const OPEN: OpenTime = { known: true, minutes: 750, days: bars(60, 0, 0, 0, 210, 240, 240), firstStart: "2026-11-19T20:30:00Z", worksThisWeek: true };
const never = () => new Promise<never>(() => {});
const shared = { clock: CLOCK, ahead: Promise.resolve(AHEAD), todayHref: "/dashboard?period=week#appointments", calendarHref: "/calendar?view=day&day=2026-11-19" };

const owner = (over: Partial<OwnerTilesProps> = {}) =>
  createElement(OwnerTiles, {
    ...shared, mine: false, ownCalendars: true, openTime: Promise.resolve(OPEN), findTimeHref: "/calendar?find=1", unfinished: Promise.resolve(2),
    attention: Promise.resolve({ clients: 3, items: 5 }), noNextBooking: Promise.resolve(14), ...over,
  });
const practitioner = (over: Partial<PractitionerTilesProps> = {}) =>
  createElement(PractitionerTiles, { ...shared, charting: Promise.resolve({ completedCount: 9, chartedWithin24hCount: 7 }), unfinished: Promise.resolve(2), ...over } as PractitionerTilesProps);

async function html(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return new Response(stream).text();
}
const tile = (page: string, id: string) => new RegExp(`<(a|div)[^>]*data-testid="${id}"[\\s\\S]*?</\\1>`).exec(page)?.[0] ?? "";
const tokens = (markup: string) => (markup.match(/<[^>]*>|[^<]+/g) ?? []).filter((token) => !token.startsWith("<!--"));
const words = (markup: string) => {
  let inIcon = false;
  const text = tokens(markup).map((token) => {
    if (token.startsWith("<svg")) inIcon = true;
    if (token === "</svg>") inIcon = false;
    return inIcon || token.startsWith("<") ? " " : token;
  });
  return text.join("").replace(/\s+/g, " ").trim();
};
const read = async (element: ReactElement, id: string) => words(tile(await html(element), id));
const withToday = (over: Partial<TodayTile>) => owner({ ahead: Promise.resolve({ ...AHEAD, today: today(over) }) });

describe("owner tiles say how the day is going", () => {
  it("shows the seven figures, each opening its own page", async () => {
    const page = await html(owner());
    const expected: Array<[string, string, string]> = [
      ["tile-today", "Appointments today 1 no-show 8 booked 4 completed 3 remaining", "/dashboard?period=week#appointments"],
      ["tile-next", "Next appointment 1:25 PM In 25 min 45 min Electrolysis", "/calendar/appt-9"],
      ["tile-hours", "Treatment hours, next 7 days 30 h 30 min Today 5 h 30 min", "/calendar?view=day&amp;day=2026-11-19"],
      ["tile-open-time", "Open time, next 7 days 12 h 30 min First today 3:30 PM", "/calendar?find=1"],
      ["tile-unfinished", "Visits not finished 2 From any day", "/dashboard/unfinished"],
      ["tile-attention", "Clients needing attention 3 5 items", "#needs-attention"],
      ["tile-no-next-booking", "Clients with no next booking 14 Nothing booked", "/dashboard/no-next-visit"],
    ];
    for (const [id, text, href] of expected) {
      expect(words(tile(page, id)), id).toBe(text);
      expect(tile(page, id), id).toContain(`href="${href}"`);
    }
    expect((page.match(/data-testid="tile-/g) ?? []).length).toBe(expected.length);
  });

  it("the bar counts completed visits and no-shows as over", async () => {
    const page = tile(await html(owner()), "tile-today");
    expect(page).toContain('aria-label="Day progress"');
    expect(page).toMatch(/aria-valuenow="6[23]"/);
  });

  it("no visits, a finished day and nothing left each read naturally", async () => {
    expect(await read(withToday({ total: 0, completed: 0, remaining: 0, noShows: 0 }), "tile-today")).toBe("Appointments today No visits Nothing is booked today");
    expect(await read(withToday({ completed: 7, remaining: 0 }), "tile-today")).toBe("Appointments today Day finished · 1 no-show 8 booked 7 completed");
    expect(await read(withToday({ completed: 5, remaining: 0, toFinish: 2 }), "tile-today")).toBe("Appointments today 2 to finish · 1 no-show 8 booked 5 completed nothing left");
  });

  it("the next visit names its day when it is not today, and says when nothing is booked", async () => {
    const next = (startsAt: string | null) => owner({ ahead: Promise.resolve({ ...AHEAD, next: startsAt ? { ...AHEAD.next!, startsAt } : null }) });
    expect(await read(next("2026-11-20T14:00:00Z"), "tile-next")).toContain("9:00 AM Tomorrow 45 min");
    expect(await read(next("2026-11-23T14:00:00Z"), "tile-next")).toContain("9:00 AM Monday 45 min");
    expect(await read(next(null), "tile-next")).toBe("Next appointment None booked In the next 7 days");
  });

  it("open time says why it cannot be known, and never guesses", async () => {
    const open = (o: OpenTime | null) => read(owner({ openTime: Promise.resolve(o) }), "tile-open-time");
    expect(await open({ known: false, reason: "paused" })).toContain("Not available New bookings are paused.");
    expect(await open({ known: false, reason: "nobody" })).toContain("Not available No one is assigned to a service.");
    expect(await open({ known: false, reason: "no_services" })).toContain("Not available Add an active service first.");
    expect(await open({ known: false, reason: "no_hours" })).toContain("Not available Set your working hours first.");
    expect(await open({ ...OPEN, minutes: 0, firstStart: null })).toContain("No openings Fully booked");
    expect(await open({ ...OPEN, minutes: 0, firstStart: null, worksThisWeek: false })).toContain("Closed No working days");
  });

  it("a real zero is a zero with its own words", async () => {
    const page = await html(owner({ unfinished: Promise.resolve(0), attention: Promise.resolve({ clients: 0, items: 0 }), noNextBooking: Promise.resolve(0) }));
    expect(words(tile(page, "tile-unfinished"))).toBe("Visits not finished 0 Nothing to finish");
    expect(words(tile(page, "tile-attention"))).toBe("Clients needing attention 0 Nothing right now");
    expect(words(tile(page, "tile-no-next-booking"))).toBe("Clients with no next booking 0 No one to rebook");
  });

  it("a failed read says Not available with no digit, and the other tiles still show", async () => {
    const page = await html(owner({ ahead: Promise.resolve(null), noNextBooking: Promise.resolve(null) }));
    for (const id of ["tile-today", "tile-next", "tile-hours", "tile-no-next-booking"]) {
      expect(words(tile(page, id)).replace("next 7 days", ""), id).toMatch(/Not available Reload to try again\.$/);
      expect(words(tile(page, id)).replace("next 7 days", ""), id).not.toMatch(/\d/);
      expect(tile(page, id)).not.toMatch(/<svg|progressbar/);
    }
    expect(words(tile(page, "tile-attention"))).toContain("3");
    expect(words(tile(page, "tile-open-time"))).toContain("12 h 30 min");
  });

  it("Mine names every tile as the owner's own and keeps the switch in its links", async () => {
    const page = await html(owner({ mine: true }));
    for (const id of ["tile-today", "tile-next", "tile-hours", "tile-open-time", "tile-unfinished", "tile-attention", "tile-no-next-booking"]) expect(words(tile(page, id)), id).toMatch(/^My /);
    for (const id of ["tile-unfinished", "tile-no-next-booking"]) expect(tile(page, id), id).toContain('?who=mine"');
    expect(await read(owner({ mine: true, ownCalendars: false }), "tile-open-time")).toMatch(/^Open time/);
  });
});

describe("practitioner tiles", () => {
  it("shows only their own work", async () => {
    const page = await html(practitioner());
    for (const id of ["tile-today", "tile-next", "tile-hours", "tile-unfinished"]) expect(words(tile(page, id)), id).toMatch(/^My /);
    expect(words(tile(page, "tile-charted"))).toBe("Charted within 24 hours 7 of 9 Last 7 days");
    expect((page.match(/data-testid="tile-/g) ?? []).length).toBe(5);
  });

  it("no visits is not drawn as a failure, and a failed read is not drawn as no visits", async () => {
    expect(await read(practitioner({ charting: Promise.resolve({ completedCount: 0, chartedWithin24hCount: 0 }) }), "tile-charted")).toContain("No visits");
    expect(await read(practitioner({ charting: Promise.resolve(null) }), "tile-charted")).toContain("Not available");
  });
});

describe("clients can see this screen", () => {
  it.each([["owner", owner], ["practitioner", practitioner]] as const)("the %s tiles hold no money and open no page that starts with money", async (_who, make) => {
    const tiles = (await html(make())).match(/<(a|div)[^>]*data-testid="tile-[\s\S]*?<\/\1>/g)!.join("");
    for (const page of [tiles, tokens(renderToStaticMarkup(make({ ahead: never(), unfinished: never() }))).join("")]) {
      expect(words(page)).not.toBe("");
      expect(page).not.toMatch(/[$€£¢]|\b(CAD|USD|revenue|collected|earned|earnings|owed|paid|payments?|service value|income|sales)\b/i);
      for (const [, href] of page.matchAll(/href="([^"]*)"/g)) expect(href).toMatch(/^(\/dashboard|\/calendar|#needs-attention)/);
    }
  });
});

describe("the page never moves while the tiles load", () => {
  const LOADING_OWNER = { ahead: never(), openTime: never(), unfinished: never(), attention: never(), noNextBooking: never() } as Partial<OwnerTilesProps>;
  const LOADING_PRACTITIONER = { ahead: never(), charting: never(), unfinished: never() } as Partial<PractitionerTilesProps>;
  const boxes = (page: string, mark: string) => {
    const starts = [...page.matchAll(/<(?:a|div)[^>]*(?:data-testid="tile-|data-metric-skeleton)/g)].map((m) => m.index);
    return starts
      .map((at, i) => page.slice(at, starts[i + 1] ?? page.length))
      .filter((box) => box.slice(0, box.indexOf(">")).includes(mark))
      .map((box) => ({
        label: /<\/i>([^<]+)/.exec(box)?.[1] ?? "",
        room: [...new Set([...box.matchAll(/(?:max-sm:)?min-h-\d+/g)].map((m) => m[0]))].sort().join(" "),
      }))
      .sort((a, b) => (a.label < b.label ? -1 : 1));
  };
  const LOADING = "data-metric-skeleton";
  const ARRIVED = 'data-testid="tile-';
  const EMPTY: DaysAhead = { today: today({ total: 0, completed: 0, remaining: 0, noShows: 0 }), next: null, hours: { minutes: 0, days: bars() } };

  it.each([["everyone", false], ["mine", true]] as const)("under %s the loading tiles carry the same labels and reserve the same room as every finished state", async (_name, mine) => {
    const loading = boxes(renderToStaticMarkup(owner({ mine, ...LOADING_OWNER })), LOADING);
    expect(loading).toHaveLength(7);
    for (const box of loading) expect(box.room, box.label).not.toBe("");
    const none = Promise.resolve(null);
    const states: Array<Partial<OwnerTilesProps>> = [
      {},
      { ahead: none, openTime: none, unfinished: none, attention: none, noNextBooking: none },
      { ahead: Promise.resolve(EMPTY), openTime: Promise.resolve({ ...OPEN, minutes: 0, firstStart: null }), unfinished: Promise.resolve(0), attention: Promise.resolve({ clients: 0, items: 0 }), noNextBooking: Promise.resolve(0) },
      { openTime: Promise.resolve({ known: false, reason: "nobody" }) },
    ];
    for (const state of states) expect(boxes(await html(owner({ mine, ...state })), ARRIVED)).toEqual(loading);
  });

  it("the practitioner's tiles hold their place too", async () => {
    const loading = boxes(renderToStaticMarkup(practitioner(LOADING_PRACTITIONER)), LOADING);
    expect(loading).toHaveLength(5);
    const none = Promise.resolve(null);
    for (const state of [{}, { ahead: none, charting: none, unfinished: none }, { ahead: Promise.resolve(EMPTY), unfinished: Promise.resolve(0) }]) expect(boxes(await html(practitioner(state)), ARRIVED)).toEqual(loading);
  });
});

describe("the dashboard never loads the Books figures", () => {
  it("no dashboard file imports a money reader for its tiles", () => {
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const files = [...walk("app/(app)/dashboard"), ...walk("lib/dashboard")];
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/loadPracticeFinance|overview-read|loadPeriodTiles/);
  });
  it("projected revenue, a covered demonstration for Kappa and not a decided exception: only its own files reach the amount, and the page only places the row", () => {
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const uses = (pattern: RegExp) => walk("app/(app)/dashboard").filter((f) => pattern.test(readFileSync(f, "utf8"))).map((f) => f.split("/").pop()).sort();
    expect(uses(/finance\/booked-ahead|projected-revenue\/ahead-card/)).toEqual(["projected-revenue-action.ts", "projected-revenue-row.tsx", "projected-revenue.tsx"]);
    expect(uses(/\bloadAheadView\b/)).toEqual(["projected-revenue-action.ts"]);
    expect(uses(/\bshowProjectedRevenueAction\b/)).toEqual(["projected-revenue-action.ts", "projected-revenue.tsx"]);
    expect(readFileSync("app/(app)/dashboard/page.tsx", "utf8")).toMatch(/\{isOwner && overviewOpen && \(\s*<Suspense key=[^>]*fallback=\{<div [^>]*\/>\}>\s*<ProjectedRevenueRow studio=\{studio\} viewer=\{practitioner\} \/>/);
  });
});
