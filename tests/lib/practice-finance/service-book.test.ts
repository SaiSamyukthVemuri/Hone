import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => { throw new Error("no read here"); } }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));

import { addDays, localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { summarizeServiceValue } from "@/lib/finance/practice-money";
import { AHEAD_DAYS, SERVICE_SCOPES, VISIT_BUCKETS, aheadPeriod, aheadSpans, centsIn, overviewRange, scopePeriod, serviceTotals, sumOf, visitsIn, visitsInGroup, type ServiceBook } from "@/lib/practice-finance/service-book";
import { buildServiceBook, type VisitRow } from "@/lib/practice-finance/service-book-build";

const row = (id: string, starts_at: string, status: string, price: number | null | "no-service" = 10000, over: Partial<VisitRow> = {}): VisitRow => ({
  id, starts_at, ends_at: new Date(Date.parse(starts_at) + 3_600_000).toISOString(), status, duration_minutes: 60, client_id: "c-" + id, practitioner_id: "p1",
  clients: { name: "Client " + id, preferred_name: null }, service: price === "no-service" ? null : { name: "Electrolysis", price_cents: price }, ...over,
});
const build = (rows: readonly VisitRow[], now: string, timezone = "America/Toronto", period = overviewRange(localDateString(new Date(now), timezone))): ServiceBook => {
  const book = buildServiceBook({ period, now: new Date(now), timezone, rows, practitionerNames: { p1: "Avery", p2: "Jordan" }, recorded: new Map() });
  if (!book) throw new Error("book refused");
  return book;
};

function random(seed: number) {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const STATUSES = ["completed", "confirmed", "cancelled", "no_show"];
const ZONES = ["America/Toronto", "America/Los_Angeles", "America/St_Johns", "America/Vancouver"];
// Spring forward, fall back, year end, a leap day and an ordinary Thursday.
const NOWS = ["2026-03-08T06:59:00Z", "2026-11-01T05:30:00Z", "2026-12-31T23:59:00Z", "2028-02-29T17:00:00Z", "2026-11-26T18:00:00Z"];

function randomStudio(seed: number) {
  const next = random(seed);
  const now = NOWS[seed % NOWS.length]!;
  const timezone = ZONES[seed % ZONES.length]!;
  const count = seed % 7 === 0 ? 0 : 1 + Math.floor(next() * 60);
  const rows = Array.from({ length: count }, (_, i) => {
    const minutes = Math.floor((next() - 0.3) * 130 * 24 * 60);
    const price = next() < 0.1 ? null : next() < 0.1 ? "no-service" as const : Math.floor(next() * 30000);
    return row("v" + i, new Date(Date.parse(now) + minutes * 60_000).toISOString(), STATUSES[Math.floor(next() * 4)]!, price, { practitioner_id: next() < 0.2 ? null : next() < 0.5 ? "p1" : "p2" });
  });
  return { rows, now, timezone, book: build(rows, now, timezone) };
}
const SEEDS = Array.from({ length: 120 }, (_, i) => i);

describe("every visit lands in exactly one bucket and every figure is the sum of its visits", () => {
  it("the five buckets partition the visits of any period", () => {
    for (const seed of SEEDS) {
      const { book } = randomStudio(seed);
      for (const period of [book, ...SERVICE_SCOPES.map((s) => scopePeriod(book.today, s))]) {
        const visits = visitsIn(book, period)!;
        const ids = VISIT_BUCKETS.flatMap((b) => visitsInGroup(visits, b).map((v) => v.id));
        expect([...ids].sort()).toEqual(visits.map((v) => v.id).sort());
        expect(new Set(ids).size).toBe(ids.length);
      }
    }
  });

  it("booked is completed plus upcoming plus past and not closed, in cents, visits and missing prices", () => {
    for (const seed of SEEDS) {
      const t = serviceTotals(randomStudio(seed).book.visits);
      for (const k of ["cents", "visits", "unpriced"] as const) expect(t.booked[k]).toBe(t.completed[k] + t.upcoming[k] + t.past_open[k]);
    }
  });

  it("a drill adds up to the figure that opens it", () => {
    for (const seed of SEEDS) {
      const { book } = randomStudio(seed);
      const totals = serviceTotals(book.visits);
      for (const g of ["booked", ...VISIT_BUCKETS] as const) expect(visitsInGroup(book.visits, g).reduce((n, v) => n + centsIn(v, g), 0)).toBe(totals[g].cents);
    }
  });

  it("booked and completed are the shared rule's figures over the same rows", () => {
    for (const seed of SEEDS) {
      const { book, rows, timezone } = randomStudio(seed);
      for (const scope of SERVICE_SCOPES) {
        const p = scopePeriod(book.today, scope);
        const from = utcInstantFromLocal(p.start, "00:00", timezone), to = utcInstantFromLocal(addDays(p.end, 1), "00:00", timezone);
        const mine = serviceTotals(visitsIn(book, p)!);
        const theirs = summarizeServiceValue(rows.filter((r) => Date.parse(r.starts_at) >= from.getTime() && Date.parse(r.starts_at) < to.getTime()).map((r) => ({ status: r.status, price_cents: (r.service as { price_cents: number | null } | null)?.price_cents ?? null })));
        const amount = (sum: typeof mine.booked) => (sum.visits > 0 && sum.unpriced === sum.visits ? null : sum.cents);
        expect({ bookedValueCents: amount(mine.booked), completedValueCents: amount(mine.completed), bookedWithoutPrice: mine.booked.unpriced, completedWithoutPrice: mine.completed.unpriced }).toEqual(theirs);
      }
    }
  });

  it("the weeks ahead add up to the next 7, 30, 60 and 90 days, and hold only visits still to come", () => {
    for (const seed of SEEDS) {
      const { book } = randomStudio(seed);
      for (const days of AHEAD_DAYS) {
        const window = visitsIn(book, aheadPeriod(book.today, days))!;
        const spans = aheadSpans(book.visits, book.today, days);
        const total = sumOf(window, "upcoming");
        expect(spans.reduce((n, w) => n + w.cents, 0)).toBe(total.cents);
        expect(spans.reduce((n, w) => n + w.visits, 0)).toBe(total.visits);
        expect(spans[0]!.start).toBe(book.today);
        expect(spans.at(-1)!.end).toBe(addDays(book.today, days - 1));
        expect(spans).toHaveLength(days === 7 ? 7 : Math.ceil(days / 7));
      }
    }
  });
});

describe("buckets and values", () => {
  const NOW = "2026-11-26T18:00:00Z";

  it("a confirmed visit is upcoming until it ends, in progress included, then past and not closed", () => {
    const b = build([row("before", "2026-11-26T16:59:59Z", "confirmed"), row("at", "2026-11-26T17:00:00Z", "confirmed"), row("after", "2026-11-26T17:00:01Z", "confirmed"), row("later", "2026-11-26T18:00:01Z", "confirmed")], NOW);
    expect(b.visits.map((v) => [v.id, v.bucket])).toEqual([["before", "past_open"], ["at", "past_open"], ["after", "upcoming"], ["later", "upcoming"]]);
  });

  it("cancelled and no-show visits keep their value beside booked, never inside it", () => {
    const t = serviceTotals(build([row("a", NOW, "completed"), row("b", NOW, "cancelled", 7000), row("c", NOW, "no_show", 9000)], NOW).visits);
    expect(t.booked).toEqual({ cents: 10000, visits: 1, unpriced: 0 });
    expect(t.cancelled).toEqual({ cents: 7000, visits: 1, unpriced: 0 });
    expect(t.no_show).toEqual({ cents: 9000, visits: 1, unpriced: 0 });
  });

  it("a missing price is counted with its reason, and a price of zero is a price", () => {
    const b = build([row("none", NOW, "completed", null), row("gone", NOW, "completed", "no-service"), row("free", NOW, "completed", 0)], NOW);
    expect(b.visits.map((v) => [v.id, v.value])).toEqual([
      ["free", { cents: 0, basis: "list_price" }],
      ["gone", { cents: null, reason: "no_service" }],
      ["none", { cents: null, reason: "no_list_price" }],
    ]);
    expect(serviceTotals(b.visits).completed).toEqual({ cents: 0, visits: 3, unpriced: 2 });
  });

  it("a visit belongs to the studio's own day, late at night and when the clocks change", () => {
    const b = build([row("late", "2026-11-01T03:30:00Z", "completed"), row("fall", "2026-11-01T06:30:00Z", "completed"), row("last", "2026-12-01T04:59:00Z", "confirmed")], NOW, "America/Toronto", { start: "2026-10-31", end: "2026-11-30" });
    expect(b.visits.map((v) => v.date)).toEqual(["2026-10-31", "2026-11-01", "2026-11-30"]);
  });

  it("a status it does not know refuses the book instead of leaving the visit out", () => {
    expect(buildServiceBook({ period: overviewRange("2026-11-26"), now: new Date(NOW), timezone: "UTC", rows: [row("x", NOW, "rescheduled")], practitionerNames: {}, recorded: new Map() })).toBeNull();
  });

  it("a period outside the book is refused, never shown as a short total", () => {
    const b = build([row("a", NOW, "completed")], NOW);
    expect(visitsIn(b, { start: "2026-10-01", end: "2026-11-30" })).toBeNull();
    expect(visitsIn(b, { start: "2026-11-01", end: "2026-11-30" })).toHaveLength(1);
  });

  it("the first book covers the week, the month and the 90 days ahead, also at the edge of a month", () => {
    expect(overviewRange("2026-11-26")).toEqual({ start: "2026-11-01", end: "2027-02-23" });
    expect(overviewRange("2026-12-01")).toEqual({ start: "2026-11-29", end: "2027-02-28" });
  });

  it("names a visit without a practitioner or a client plainly", () => {
    const [v] = build([row("a", NOW, "completed", 100, { practitioner_id: null, client_id: null, clients: null })], NOW).visits;
    expect(v).toMatchObject({ practitioner: "Unassigned", client: "Client", clientId: null });
  });
});
