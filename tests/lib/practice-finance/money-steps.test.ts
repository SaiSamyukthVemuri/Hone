import { describe, expect, it } from "vitest";

import { buildMoneySteps, type MoneyStepKey, type MoneySteps } from "@/lib/practice-finance/money-steps";
import type { RevenueEntry } from "@/lib/practice-finance/revenue";
import { VISIT_BUCKETS, serviceTotals, type RecordedPrice, type ServiceVisit, type VisitBucket } from "@/lib/practice-finance/service-book";

const agreed = (priceCents: number, taxCents = 0): RecordedPrice => ({ basis: "agreed_fee", priceCents, taxCents });
function visit(id: string, bucket: VisitBucket, list: number | null, recorded: RecordedPrice | null = null): ServiceVisit {
  const cents = list ?? 0, booked = bucket !== "cancelled" && bucket !== "no_show";
  return {
    id, date: "2026-11-10", startsAt: "2026-11-10T15:00:00Z", minutes: 60, bucket, clientId: "c", client: "Client", practitionerId: "p1", practitioner: "Avery", service: "Electrolysis",
    value: list === null ? { cents: null, reason: "no_list_price" } : { cents: list, basis: "list_price" }, counted: { bookedCents: booked ? cents : 0, completedCents: bucket === "completed" ? cents : 0 }, recorded,
  };
}
const paid = (appointmentId: string | undefined, gross: number, over: Partial<RevenueEntry> = {}): RevenueEntry => ({
  ...(appointmentId ? { appointmentId } : {}), date: "2026-11-10", practitioner: "Avery", grossCollectedCents: gross, refundsCents: 0, netCollectedCents: gross - (over.refundsCents ?? 0),
  waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 60, taxCollectedCents: 0, ...over,
});
const net = (entries: readonly RevenueEntry[]) => entries.reduce((n, e) => n + e.netCollectedCents, 0);
const build = (visits: readonly ServiceVisit[], entries: readonly RevenueEntry[], netCollectedCents = net(entries)) => buildMoneySteps({ visits, entries, netCollectedCents });
const amounts = (m: MoneySteps) => Object.fromEntries(m.steps.filter((s) => s.kind === "step").map((s) => [s.key, s.cents]));

function expectExact(m: MoneySteps, visits: readonly ServiceVisit[], netCollectedCents: number) {
  const totals = serviceTotals(visits);
  let running = 0;
  for (const s of m.steps) {
    const rows = s.rows.reduce((n, r) => n + r.cents, 0);
    if (s.kind === "step") { running += s.cents; expect(rows).toBe(s.cents); }
    else if (s.key === "booked") running = s.cents;
    // A total is never where the walk is corrected: the steps before it must already have arrived.
    expect([s.key, s.runningCents]).toEqual([s.key, running]);
  }
  const at = (key: MoneyStepKey) => m.steps.find((s) => s.key === key)!.cents;
  expect([at("booked"), at("completed"), at("collected")]).toEqual([totals.booked.cents, totals.completed.cents, netCollectedCents]);
  for (const a of m.asides) expect([a.key, a.cents]).toEqual([a.key, totals[a.key as "cancelled" | "no_show"].cents]);
}

function random(seed: number) {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

describe("the steps from booked service value to money collected", () => {
  it("add up exactly for any mix of visits, prices, payments, fees, waivers and refunds", () => {
    for (let seed = 0; seed < 300; seed += 1) {
      const next = random(seed);
      const upTo = (n: number) => Math.floor(next() * n);
      const visits = Array.from({ length: upTo(40) }, (_, i) => visit("v" + i, VISIT_BUCKETS[upTo(5)]!, next() < 0.15 ? null : upTo(30000), next() < 0.3 ? null : next() < 0.2 ? { basis: null, reason: "ambiguous" } : agreed(upTo(30000), upTo(4000))));
      const entries = [...visits.filter(() => next() < 0.7).map((v) => v.id), ...Array.from({ length: upTo(3) }, (_, i) => (i === 0 ? undefined : "gone" + i))].map((id) => {
        const gross = next() < 0.2 ? 0 : upTo(40000);
        const fee = next() < 0.2 ? gross : 0;
        return paid(id, gross, { refundsCents: next() < 0.2 ? upTo(gross + 1) : 0, waivedCents: next() < 0.2 ? upTo(20000) : 0, unresolvedCount: next() < 0.1 ? 1 : 0, taxCollectedCents: next() < 0.3 ? null : 0, ...(fee > 0 ? { feeGrossCents: fee } : {}), ...(next() < 0.2 ? { soleCard: true as const } : {}) });
      });
      const total = net(entries);
      const m = build(visits, entries);
      expectExact(m, visits, total);
      const gaps = (["not_collected", "unconfirmed", "above_price", "no_price_recorded"] as const).flatMap((k) => m.steps.find((s) => s.key === k)?.rows.map((r) => r.appointmentId) ?? []);
      expect(new Set(gaps).size).toBe(gaps.length);
    }
  });

  it("an amount that no visit explains is a step of its own, never spread over the others", () => {
    const visits = [visit("a", "completed", 10000, agreed(10000))];
    const m = build(visits, [paid("a", 10000)], 12500);
    expect(amounts(m)).toEqual({ unmatched: 2500 });
    expect(m.unexplained).toEqual({ cents: 2500, rows: 1 });
    expectExact(m, visits, 12500);
  });

  it("a payment for a visit that is not in the book keeps its own row, so it can still be opened", () => {
    const m = build([visit("a", "completed", 10000, agreed(10000))], [paid("a", 10000), paid("gone", 4000), paid(undefined, 500)]);
    expect(m.steps.find((s) => s.key === "unmatched")!.rows.map((r) => [r.appointmentId, r.date, r.cents])).toEqual([["gone", "2026-11-10", 4000], [null, "2026-11-10", 500]]);
    expect(m.unexplained).toEqual({ cents: 4500, rows: 2 });
  });

  it("money taken without a recorded price is named as unexplained, but a matching payment needs no step", () => {
    expect(build([visit("a", "completed", 10000)], [paid("a", 8000)])).toMatchObject({ unexplained: { cents: -2000, rows: 1 } });
    expect(amounts(build([visit("a", "completed", 10000)], [paid("a", 10000)]))).toEqual({});
    expect(amounts(build([visit("a", "completed", 10000)], []))).toEqual({ not_collected: -10000 });
  });

  it("only what was needed of a waiver is used, and an unconfirmed payment is not called unpaid", () => {
    expect(amounts(build([visit("a", "completed", 10000, agreed(10000))], [paid("a", 6000, { waivedCents: 9000 })]))).toEqual({ waived: -4000 });
    expect(amounts(build([visit("a", "completed", 10000, agreed(10000))], [paid("a", 0, { unresolvedCount: 1 })]))).toEqual({ unconfirmed: -10000 });
  });

  it("a fee on a no-show, a deposit on a later visit and a refund each have their own step", () => {
    const visits = [visit("n", "no_show", 10000), visit("u", "upcoming", 7000), visit("r", "completed", 9000, agreed(9000))];
    const m = build(visits, [paid("n", 5000, { feeOnly: true }), paid("u", 2000), paid("r", 9000, { refundsCents: 9000 })]);
    expect(amounts(m)).toEqual({ upcoming: -7000, open_visits: 2000, fees: 5000, refunds: -9000 });
    expect(m.asides.map((a) => [a.key, a.cents])).toEqual([["no_show", 10000]]);
    expectExact(m, visits, 7000);
  });

  it("tax inside or on top of the price is never counted as service value", () => {
    expect(amounts(build([visit("a", "completed", 10000, agreed(10000, 1300))], [paid("a", 11300)]))).toEqual({ tax: 1300 });
    expect(amounts(build([visit("a", "completed", 11300, agreed(10000, 1300))], [paid("a", 11300)]))).toEqual({ price_changed: -1300, tax: 1300 });
  });

  it("a studio with nothing in it has three zero totals and no steps", () => {
    const m = build([], []);
    expect(m.steps.map((s) => [s.key, s.cents, s.rows.length])).toEqual([["booked", 0, 0], ["completed", 0, 0], ["collected", 0, 0]]);
    expect(m.unexplained).toEqual({ cents: 0, rows: 0 });
  });
});
