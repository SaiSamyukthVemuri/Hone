import { describe, expect, it, vi } from "vitest";

import { openBook, draftStatement, statementLines, totals, type Source, type Statement } from "@/lib/commissions/book";
import { netEvents, workOut, type MoneyEvent, type Visit } from "@/lib/commissions/engine";
import { allocate, percentOf } from "@/lib/commissions/money";
import { periodLabel, periodOf, shiftPeriod } from "@/lib/commissions/periods";
import { ownPart } from "@/lib/commissions/own-source";
import { byPerson, nextPeriod, sums } from "@/lib/commissions/report";
import { entrySteps } from "@/lib/commissions/words";
import { agreementOn, commissionOn, monthProblem, replacedBy, ruleProblems, type Agreement, type Pay, type Rule } from "@/lib/commissions/rules";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("no database here"); } }));

const A = "a", B = "b";
const pct = (bps: number): Pay => ({ type: "percent", bps });
const TIERS: Pay = { type: "tiers", tiers: [{ from_cents: 0, bps: 3500 }, { from_cents: 500000, bps: 4500 }] };
const everything = (pay: Pay): Rule => ({ id: "all", for: { all: true }, pay });
let n = 0;
const agreement = (who: string | null, pay: Pay, x: Partial<Agreement> = {}): Agreement => ({ id: `ag${++n}`, practitioner_id: who, version: 1, effective_from: "2026-01-01", effective_to: null, rules: [everything(pay)], ...x });
const pay = (key: string, gross: number, on = "2026-03-10", x: Partial<MoneyEvent> = {}): MoneyEvent => ({ key, type: "payment", method: "card", of: null, at: `${on}T15:00:00Z`, on, gross, tax: null, bill: null, currency: "cad", confirmed: true, ...x });
const refund = (key: string, of: string, gross: number, on = "2026-03-11", x: Partial<MoneyEvent> = {}): MoneyEvent => pay(key, gross, on, { type: "refund", of, ...x });
const visit = (id: string, events: MoneyEvent[], x: Partial<Visit> = {}): Visit => ({
  id, on: "2026-03-10", at: "2026-03-10T14:00:00Z", status: "completed", elapsed: 60, booked: A, service_id: null, service: "Electrolysis 60", modality: "electrolysis", client_id: null,
  chart: [{ who: A, minutes: 60 }], set: null, events, ...x,
});
/** The owner says who worked: what a visit shared by two people needs. */
const said = (people: { who: string; minutes: number | null }[]) => ({ set: { version: 1, mode: "own_rates" as const, pool_bps: null, split: "time" as const, people } });
const run = (visits: Visit[], agreements: Agreement[]) => workOut({ visits, agreements, currency: "cad" });
const owed = (r: ReturnType<typeof run>, who = A) => r.lines.filter((l) => l.practitioner === who && !l.pending).reduce((s, l) => s + l.amount, 0);

describe("the owner's examples", () => {
  it("pays 40% of $1,000", () => expect(owed(run([visit("v", [pay("p", 100000)])], [agreement(A, pct(4000))]))).toBe(40000));
  it("uses the price after a discount and leaves tax out: $130 at 40% is $52", () =>
    expect(owed(run([visit("v", [pay("p", 14690, "2026-03-10", { tax: 1690 })])], [agreement(A, pct(4000))]))).toBe(5200));
  it("pays $40 on the first $100, $12 on the next $30 and takes $20 back for a $50 refund", () => {
    const r = run([visit("v", [pay("p1", 10000), pay("p2", 3000, "2026-03-20"), refund("r", "p1", 5000, "2026-04-02")])], [agreement(A, pct(4000))]);
    expect(r.lines.map((l) => [l.on, l.amount])).toEqual([["2026-03-10", 4000], ["2026-03-20", 1200], ["2026-04-02", -2000]]);
  });
  it("splits a $6,000 month at $5,000: $2,200, also inside the payment that crosses the line", () => {
    const r = run([visit("v1", [pay("p1", 480000, "2026-03-02")]), visit("v2", [pay("p2", 120000, "2026-03-20")])], [agreement(A, TIERS)]);
    expect(r.lines.map((l) => l.amount)).toEqual([168000, 7000 + 45000]);
    expect(owed(r)).toBe(220000);
  });
  it("shares $300 by minutes at each person's rate: $80 and $50", () => {
    const r = run([visit("v", [pay("p", 30000)], said([{ who: A, minutes: 60 }, { who: B, minutes: 30 }]))], [agreement(A, pct(4000)), agreement(B, pct(5000))]);
    expect([owed(r, A), owed(r, B)]).toEqual([8000, 5000]);
  });
  it("divides a 40% pool on $300 by minutes: $80 and $40", () => {
    const r = run([visit("v", [pay("p", 30000)], { set: { version: 1, mode: "pool", pool_bps: 4000, split: "time", people: [{ who: A, minutes: 60 }, { who: B, minutes: 30 }] } })], []);
    expect([owed(r, A), owed(r, B)]).toEqual([8000, 4000]);
    expect(r.lines.map((l) => l.qualifying)).toEqual([20000, 10000]);
  });
});

describe("defect A: a refund must name an eligible payment", () => {
  const forty = [agreement(A, pct(4000))];
  const refused = (events: MoneyEvent[]) => {
    const r = run([visit("v", events)], forty);
    expect(r.lines).toEqual([]);
    expect(r.reviews).toEqual([{ visit: "v", reason: "money_unclear" }]);
  };
  it("$300 pays $120, a $50 refund leaves $100", () => expect(owed(run([visit("v", [pay("p", 30000), refund("r1", "p", 5000)])], forty))).toBe(10000));
  it("refuses a refund that names a refund, instead of paying $80", () => refused([pay("p", 30000), refund("r1", "p", 5000), refund("r2", "r1", 5000, "2026-03-12")]));
  it("refuses a refund with no payment, or with another visit's payment", () => { refused([refund("r1", "missing", 5000)]); refused([pay("p", 30000), refund("r1", "other-visit", 5000)]); });
  it("refuses refunds that add up to more than the payment", () => refused([pay("p", 30000), refund("r1", "p", 20000), refund("r2", "p", 10001, "2026-03-12")]));
  it("refuses a refund of money that never arrived", () => refused([pay("p", 30000, "2026-03-10", { confirmed: false }), refund("r1", "p", 5000)]));
  it("refuses a refund in another currency and a visit paid in two", () => { refused([pay("p", 30000), refund("r1", "p", 5000, "2026-03-12", { currency: "usd" })]); refused([pay("p", 30000), pay("q", 100, "2026-03-11", { currency: "usd" })]); });
  it("counts a repeated event once", () => expect(owed(run([visit("v", [pay("p", 30000), pay("p", 30000), refund("r", "p", 5000), refund("r", "p", 5000)])], forty))).toBe(10000));
  it("gives the same answer whatever order events arrive in, even a refund stamped before its payment", () => {
    const events = [pay("p", 30000), refund("r1", "p", 5000, "2026-03-09"), pay("q", 1001, "2026-03-15"), refund("r2", "q", 1001, "2026-03-16")];
    const want = run([visit("v", events)], forty).lines;
    expect(owed(run([visit("v", events)], forty))).toBe(10000);
    expect(run([visit("v", [...events].reverse())], forty).lines).toEqual(want);
  });
  it("a full refund always lands on exactly zero", () => {
    let seed = 11;
    const rnd = (m: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % m;
    for (let i = 0; i < 300; i++) {
      const gross = 1 + rnd(200000), first = 1 + rnd(gross), bill = { total: gross, tax: rnd(Math.max(1, Math.floor(gross / 7))) };
      const events = [pay("p", gross, "2026-03-10", { bill }), refund("r1", "p", first, "2026-03-11", { tax: i % 2 ? Math.min(first, rnd(200)) : null }), ...(gross > first ? [refund("r2", "p", gross - first, "2026-03-12")] : [])];
      const r = run([visit("v", events, said([{ who: A, minutes: 1 + rnd(90) }, { who: B, minutes: 1 + rnd(90) }]))], [agreement(A, TIERS), agreement(B, pct(rnd(10001)))]);
      expect([owed(r, A), owed(r, B)]).toEqual([0, 0]);
    }
  });
});

describe("defect B: nobody can be promised more than the money that came in", () => {
  it("refuses a 120% pool, a negative one and one that isn't whole", () => {
    for (const pool_bps of [12000, -1, 10.5, null]) {
      const r = run([visit("v", [pay("p", 30000)], { set: { version: 1, mode: "pool", pool_bps, split: "equal", people: [{ who: A, minutes: null }, { who: B, minutes: null }] } })], []);
      expect(r).toEqual({ lines: [], reviews: [{ visit: "v", reason: "money_unclear" }] });
    }
  });
  it("accepts 0% and 100% and never passes 100% in total", () => {
    for (const bps of [0, 10000]) {
      const r = run([visit("v", [pay("p", 29999)], { set: { version: 1, mode: "pool", pool_bps: bps, split: "time", people: [{ who: A, minutes: 7 }, { who: B, minutes: 13 }, { who: "c", minutes: 11 }] } })], []);
      expect(r.lines.reduce((s, l) => s + l.amount, 0)).toBe(bps === 0 ? 0 : 29999);
    }
  });
  it("refuses any rate outside 0% to 100% before it is saved, and the arithmetic refuses it too", () => {
    for (const bps of [12000, 10001, -1, 0.5, Number.NaN]) {
      expect(ruleProblems([everything(pct(bps))])).toEqual(["A rate must be between 0% and 100%."]);
      expect(() => percentOf(100, bps)).toThrow();
    }
    expect(ruleProblems([everything({ type: "tiers", tiers: [{ from_cents: 0, bps: 3500 }, { from_cents: 100, bps: 12000 }] })])).toHaveLength(1);
    expect(ruleProblems([everything(pct(0))])).toEqual([]);
    expect(ruleProblems([everything(pct(10000))])).toEqual([]);
  });
  it("refuses custom shares that don't total 100%", () => {
    const r = run([visit("v", [pay("p", 30000)], { set: { version: 1, mode: "own_rates", pool_bps: null, split: "custom", people: [{ who: A, minutes: null, share_bps: 6000 }, { who: B, minutes: null, share_bps: 6000 }] } })], [agreement(null, pct(4000))]);
    expect(r).toEqual({ lines: [], reviews: [{ visit: "v", reason: "minutes_missing" }] });
  });
  it("shared parts always add back to the money, at any split", () => {
    for (let t = -50; t <= 50; t++) expect(allocate(t, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(t);
  });
});

describe("rules", () => {
  const rules: Rule[] = [{ id: "s", for: { services: ["svc"] }, pay: pct(4500) }, { id: "m", for: { modalities: ["consultation"] }, pay: pct(2000) }, { id: "x", for: { modalities: ["laser"] }, pay: { type: "none" } }, everything(pct(4000))];
  it("a named service beats its treatment type, which beats everything else", () => {
    const go = (service_id: string | null, modality: string | null) => owed(run([visit("v", [pay("p", 10000)], { service_id, modality })], [agreement(A, pct(1), { rules })]));
    expect([go("svc", "consultation"), go("other", "consultation"), go(null, "laser"), go(null, null)]).toEqual([4500, 2000, 0, 4000]);
  });
  it("refuses two rates for the same treatment, and no rate for the rest", () => {
    expect(ruleProblems([...rules, { id: "z", for: { services: ["svc"] }, pay: pct(1) }])).toEqual(["Two rates cover the same treatment. Keep one of them."]);
    expect(ruleProblems(rules.slice(0, 3))).toEqual(["Choose one rate for everything else."]);
    expect(ruleProblems([everything({ type: "tiers", tiers: [{ from_cents: 0, bps: 1 }, { from_cents: 0, bps: 2 }] })])).toEqual(["Each step must start at a higher amount than the one before."]);
  });
  it("a set amount per finished treatment is earned once, however many payments there are, even when free", () => {
    const fixed: Pay = { type: "fixed", cents: 2500, earned: "completed" };
    expect(owed(run([visit("v", [pay("p", 5000), pay("q", 5000, "2026-03-12"), refund("r", "p", 5000)])], [agreement(A, fixed)]))).toBe(2500);
    expect(owed(run([visit("v", [])], [agreement(A, fixed)]))).toBe(2500);
    expect(owed(run([visit("v", [pay("p", 5000)], { status: "confirmed" })], [agreement(A, fixed)]))).toBe(0);
  });
  it("a set amount once paid is earned once and goes back on a full refund", () => {
    const fixed: Pay = { type: "fixed", cents: 2500, earned: "paid" };
    const r = run([visit("v", [pay("p", 5000), pay("q", 5000, "2026-03-12"), refund("r", "p", 5000, "2026-03-13"), refund("s", "q", 5000, "2026-03-14")])], [agreement(A, fixed)]);
    expect(r.lines.map((l) => l.amount)).toEqual([2500, 0, 0, -2500]);
  });
  it("a temporary rate ends by itself and the earlier one returns", () => {
    const list = [agreement(A, pct(4000)), agreement(A, pct(3500), { version: 2, effective_from: "2026-03-01", effective_to: "2026-03-31" })];
    const at = (on: string) => owed(run([visit("v", [pay("p", 10000, on)], { on })], list));
    expect([at("2026-02-28"), at("2026-03-01"), at("2026-03-31"), at("2026-04-01")]).toEqual([4000, 3500, 3500, 4000]);
  });
  it("the visit's day decides the rate, not the day it was paid; one person's change leaves others alone", () => {
    const list = [agreement(A, pct(4000)), agreement(A, pct(5000), { version: 2, effective_from: "2026-04-01" }), agreement(B, pct(3000))];
    const r = run([visit("v", [pay("p", 10000, "2026-04-05")]), visit("w", [pay("q", 10000)], { booked: B, chart: [{ who: B, minutes: 30 }] })], list);
    expect([owed(r, A), owed(r, B)]).toEqual([4000, 3000]);
  });
  it("a refund next month returns to the month of its payment, so a step unwinds exactly", () => {
    const r = run([visit("v1", [pay("p1", 600000, "2026-03-02"), refund("r1", "p1", 200000, "2026-04-03")]), visit("v2", [pay("p2", 10000, "2026-04-01")], { on: "2026-04-01" })], [agreement(A, TIERS)]);
    expect(r.lines.map((l) => [l.on, l.amount])).toEqual([["2026-03-02", 220000], ["2026-04-01", 3500], ["2026-04-03", -(45000 + 35000)]]);
  });
  it("steps carry on across versions of the same agreement, and cover whole months", () => {
    const list = [agreement(A, TIERS), agreement(A, TIERS, { version: 2, effective_from: "2026-03-15" })];
    expect(owed(run([visit("v1", [pay("p1", 480000, "2026-03-02")], { on: "2026-03-02" }), visit("v2", [pay("p2", 120000, "2026-03-20")], { on: "2026-03-20" })], list))).toBe(220000);
    const rules = [everything(TIERS)];
    expect([monthProblem(rules, "2026-03-01", null), monthProblem(rules, "2026-03-01", "2026-04-30"), monthProblem([everything(pct(1))], "2026-03-09", "2026-03-10")]).toEqual([null, null, null]);
    expect(monthProblem(rules, "2026-03-15", null)).toContain("Start on the 1st");
    expect(monthProblem(rules, "2026-03-01", "2026-04-15")).toContain("End on the last day");
  });
  it("a set amount never passes the money it is paid from, and nobody with no share gets it", () => {
    const paid = agreement(null, { type: "fixed", cents: 2500, earned: "paid" }), done = agreement(null, { type: "fixed", cents: 2500, earned: "completed" });
    expect(owed(run([visit("v", [pay("p", 100), pay("q", 9900, "2026-03-12")])], [paid]))).toBe(2500);
    expect(run([visit("v", [pay("p", 100)])], [paid]).lines[0].amount).toBe(100);
    const none = { set: { version: 1, mode: "own_rates" as const, pool_bps: null, split: "custom" as const, people: [{ who: A, minutes: null, share_bps: 10000 }, { who: B, minutes: null, share_bps: 0 }] } };
    expect(owed(run([visit("v", [pay("p", 100)], none)], [done]), B)).toBe(0);
  });
  it("steps are exact to the cent on each side", () => {
    expect([500000, 500001, 500100].map((c) => commissionOn(TIERS, c))).toEqual([175000, 175000, 175045]);
  });
});

describe("who did the work is never guessed", () => {
  it("asks when a finished visit has no chart, even with someone booked", () =>
    expect(run([visit("v", [pay("p", 10000)], { chart: [] })], [agreement(null, pct(4000))])).toEqual({ lines: [], reviews: [{ visit: "v", reason: "no_chart" }] }));
  it("asks when the chart names someone other than the person booked, or anyone beside them, and pays who the owner says", () => {
    const people = [{ who: B, minutes: 30 }];
    for (const x of [{ chart: people }, { booked: null }, { chart: [{ who: A, minutes: 30 }, ...people] }])
      expect(run([visit("v", [pay("p", 10000)], x)], [agreement(null, pct(4000))])).toEqual({ lines: [], reviews: [{ visit: "v", reason: "confirm_people" }] });
    expect(owed(run([visit("v", [pay("p", 10000)], said(people))], [agreement(null, pct(4000))]), B)).toBe(4000);
  });
  it("asks when Stripe reports a refund Hone hasn't recorded", () =>
    expect(run([visit("v", [pay("p", 10000)], { refund_unclear: true })], [agreement(A, pct(4000))])).toEqual({ lines: [], reviews: [{ visit: "v", reason: "refund_unclear" }] }));
  it("asks when two people charted and one has no minutes", () =>
    expect(run([visit("v", [pay("p", 10000)], { chart: [{ who: A, minutes: 30 }, { who: B, minutes: null }] })], [agreement(null, pct(4000))]).reviews).toEqual([{ visit: "v", reason: "minutes_missing" }]));
  it("says who has no agreement and still pays the other person", () => {
    const r = run([visit("v", [pay("p", 10000)], said([{ who: A, minutes: 30 }, { who: B, minutes: 30 }]))], [agreement(A, pct(4000))]);
    expect([owed(r, A), r.reviews]).toEqual([2000, [{ visit: "v", reason: "no_agreement", practitioner: B }]]);
  });
  it("keeps money on a cancelled visit for the owner to decide", () =>
    expect(run([visit("v", [pay("p", 10000)], { status: "cancelled" })], [agreement(A, pct(4000))])).toEqual({ lines: [], reviews: [{ visit: "v", reason: "not_done" }] }));
  it("shows money on an unfinished visit and unconfirmed transfers as pending, never owed", () => {
    const early = run([visit("v", [pay("p", 10000)], { status: "confirmed" })], [agreement(A, pct(4000))]);
    expect([owed(early), early.lines[0].pending, early.lines[0].amount]).toEqual([0, true, 4000]);
    const transfer = run([visit("v", [pay("p", 10000), pay("t", 5000, "2026-03-11", { confirmed: false, method: "e_transfer" })])], [agreement(A, pct(4000))]);
    expect([owed(transfer), transfer.lines[1].pending, transfer.lines[1].amount]).toEqual([4000, true, 2000]);
  });
});

describe("tax", () => {
  it("follows the bill each payment was taken on, and never leaves the range of the payment", () => {
    const cents = { total: 3, tax: 0 }, bill = { total: 11300, tax: 1300 };
    const nets = netEvents([pay("p", 3, "2026-03-10", { bill: cents }), pay("q", 5647, "2026-03-11", { bill }), pay("r", 5650, "2026-03-12", { bill })])!;
    expect(nets.map((n) => n.net)).toEqual([3, 4997, 5000]);
    const tiny = netEvents([pay("p", 8, "2026-03-10", { bill: { total: 8, tax: 0 } }), pay("q", 1, "2026-03-11", { bill: { total: 100, tax: 90 } })])!;
    expect(tiny.map((n) => n.net)).toEqual([8, 0]);
  });
  it("splits a bill's tax across its payments without losing a cent", () => {
    const bill = { total: 11300, tax: 1300 };
    const nets = netEvents([pay("p", 3333, "2026-03-10", { bill }), pay("q", 3333, "2026-03-11", { bill }), pay("r", 4634, "2026-03-12", { bill })])!;
    expect(nets.reduce((s, x) => s + x.net, 0)).toBe(10000);
  });
  it("refuses tax above the amount", () => expect(netEvents([pay("p", 100, "2026-03-10", { tax: 101 })])).toBeNull());
});

const source = (visits: Visit[], agreements: Agreement[], x: Partial<Source> = {}): Source => ({
  settings: { enabled: true, tracks_from: "2026-01-01", period_kind: "month", period_anchor: "2024-01-01", practitioner_access: true, revision: 1, updated_at: "" },
  today: "2026-05-15", fingerprint: "f", currency: "cad", visits, agreements, adjustments: [], statements: [], ...x,
});
const MARCH = { start: "2026-03-01", end: "2026-03-31" }, APRIL = { start: "2026-04-01", end: "2026-04-30" };
function close(s: Source, period = MARCH, who = A): Source {
  const d = draftStatement(s, openBook(s), who, "cad", period);
  const st: Statement = { id: `st${s.statements.length}`, practitioner_id: who, currency: "cad", period_start: d.period.start, period_end: d.period.end, earned_cents: d.earned, adjustment_cents: d.adjustments, brought_forward_cents: d.broughtForward, due_cents: d.due, finalized_at: "", carried_into: null, payment: null, lines: JSON.parse(JSON.stringify(statementLines(d))) };
  return { ...s, statements: [...s.statements.map((o) => (o.due_cents < 0 && !o.carried_into ? { ...o, carried_into: st.id } : o)), st] };
}

describe("money still waiting is worked out on top of all the money that arrived", () => {
  const waiting = { method: "e_transfer" as const, confirmed: false };
  const amounts = (r: ReturnType<typeof run>) => ({ owed: owed(r), pending: r.lines.filter((l) => l.pending).reduce((s, l) => s + l.amount, 0) });
  it("a set amount already earned isn't promised again for an earlier transfer", () => {
    const fixed = [agreement(A, { type: "fixed", cents: 2500, earned: "paid" })];
    expect(amounts(run([visit("v", [pay("t", 10000, "2026-03-09", waiting), pay("p", 10000)])], fixed))).toEqual({ owed: 2500, pending: 0 });
    expect(amounts(run([visit("v", [pay("t", 10000, "2026-03-09"), pay("p", 10000)])], fixed))).toEqual({ owed: 2500, pending: 0 });
  });
  it("an earlier transfer is estimated at the month's later step, and confirming it changes no total", () => {
    const visits = (x: Partial<MoneyEvent>) => [visit("v1", [pay("t", 100000, "2026-03-02", x)]), visit("v2", [pay("p", 500000, "2026-03-20")])];
    expect(amounts(run(visits(waiting), [agreement(A, TIERS)]))).toEqual({ owed: 175000, pending: 45000 });
    expect(amounts(run(visits({}), [agreement(A, TIERS)]))).toEqual({ owed: 220000, pending: 0 });
  });
});

describe("a finalized visit under review keeps its place in the month", () => {
  const TEN_TWENTY: Pay = { type: "tiers", tiers: [{ from_cents: 0, bps: 1000 }, { from_cents: 10000, bps: 2000 }] };
  const corrections = (s: Source) => openBook(s).entries.filter((e) => e.kind === "correction").map((e) => [e.visit, e.amount]);
  const broken: [string, Partial<Visit>][] = [
    ["its chart is gone", { chart: [] }],
    ["it is no longer finished", { status: "confirmed" }],
    ["it names someone else", { booked: B, chart: [{ who: B, minutes: 60 }] }],
    ["Stripe reports a refund Hone hasn't recorded", { refund_unclear: true }],
  ];
  const first = visit("v1", [pay("p1", 10000, "2026-03-02")]), second = visit("v2", [pay("p2", 10000, "2026-03-03")]);
  for (const [why, x] of broken)
    it(`takes nothing back from the next visit when ${why}`, () => {
      const closed = close(source([first, second], [agreement(null, TEN_TWENTY)]));
      expect(closed.statements[0].lines.map((l) => l.amount)).toEqual([1000, 2000]);
      const s = { ...closed, visits: [{ ...first, ...x }, second] };
      expect(corrections(s)).toEqual([]);
      expect([...openBook(s).held]).toEqual(["v1"]);
    });
  it("also when the visit itself paid nothing, below the first step", () => {
    const zeroFirst: Pay = { type: "tiers", tiers: [{ from_cents: 0, bps: 0 }, { from_cents: 10000, bps: 2000 }] };
    const closed = close(source([first, second], [agreement(A, zeroFirst)]));
    expect(corrections({ ...closed, visits: [{ ...first, chart: [] }, second] })).toEqual([]);
  });
  it("new money that month is paid at the step the frozen visit reached", () => {
    const closed = close(source([first], [agreement(A, TEN_TWENTY)]), { start: "2026-03-01", end: "2026-03-07" });
    const later = visit("v3", [pay("p3", 10000, "2026-03-20")]);
    const open = openBook({ ...closed, visits: [{ ...first, chart: [] }, later] }).entries.filter((e) => !e.statement);
    expect(open.map((e) => [e.visit, e.amount])).toEqual([["v3", 2000]]);
  });
  it("a refund in the frozen visit counts in the month of its payment", () => {
    const back = visit("v1", [pay("p1", 10000, "2026-03-02"), refund("r1", "p1", 4000, "2026-03-04")]);
    const closed = close(source([back, second], [agreement(A, TEN_TWENTY)]));
    expect(corrections({ ...closed, visits: [{ ...back, chart: [] }, second] })).toEqual([]);
  });
  it("money from a shared pool still doesn't count toward anyone's steps", () => {
    const pooled = visit("v1", [pay("p1", 10000, "2026-03-02")], { set: { version: 1, mode: "pool", pool_bps: 4000, split: "equal", people: [{ who: A, minutes: 60 }] } });
    const closed = close(source([pooled, second], [agreement(A, TEN_TWENTY)]));
    expect(closed.statements[0].lines.map((l) => l.amount)).toEqual([4000, 1000]);
    expect(corrections({ ...closed, visits: [{ ...pooled, refund_unclear: true }, second] })).toEqual([]);
  });
  it("once the owner answers, the correction lands", () => {
    const closed = close(source([first, second], [agreement(null, TEN_TWENTY)]));
    const answered = { ...first, chart: [], ...said([{ who: B, minutes: 60 }]) };
    expect(corrections({ ...closed, visits: [answered, second] }).filter(([v]) => v === "v2")).toEqual([["v2", -1000]]);
  });
});

describe("closed statements", () => {
  const ags = [agreement(A, pct(4000))];
  it("never change; a later refund lands in the next one", () => {
    const paid = visit("v", [pay("p", 30000)]);
    const closed = close(source([paid], ags));
    const after = { ...closed, visits: [visit("v", [...paid.events, refund("r", "p", 5000, "2026-04-02")])] };
    expect(after.statements[0].due_cents).toBe(12000);
    const d = draftStatement(after, openBook(after), A, "cad", APRIL);
    expect([d.period.start, d.earned, d.adjustments, d.due]).toEqual(["2026-04-01", 0, -2000, -2000]);
  });
  it("a changed record becomes one correction that shows both amounts", () => {
    const closed = close(source([visit("v", [pay("p", 30000)])], ags));
    const moved = { ...closed, visits: [visit("v", [pay("p", 30000)], said([{ who: A, minutes: 30 }, { who: B, minutes: 30 }]))], agreements: [...ags, agreement(B, pct(5000))] };
    const open = openBook(moved).entries.filter((e) => !e.statement);
    expect(open.map((e) => [e.practitioner, e.kind, e.on, e.amount, e.detail.was, e.detail.now])).toEqual([[B, "earned", "2026-03-10", 7500, undefined, undefined], [A, "correction", "2026-04-01", -6000, 12000, 6000]]);
  });
  it("a payment entered late for a closed month isn't lost", () => {
    const closed = close(source([visit("v", [pay("p", 30000)])], ags));
    const late = { ...closed, visits: [...closed.visits, visit("w", [pay("q", 10000, "2026-03-30")])] };
    expect(draftStatement(late, openBook(late), A, "cad", APRIL).due).toBe(4000);
  });
  it("a balance below zero is carried once", () => {
    const base = close(source([visit("v", [pay("p", 30000)])], ags));
    const refunded = { ...base, visits: [visit("v", [pay("p", 30000), refund("r", "p", 30000, "2026-04-02")])], statements: base.statements.map((s) => ({ ...s, payment: { id: "x", amount_cents: 12000, paid_on: "2026-04-01", method: "cash" as const } })) };
    const april = close(refunded, APRIL);
    expect(april.statements[1].due_cents).toBe(-12000);
    const may = close({ ...april, visits: [...april.visits, visit("w", [pay("q", 50000, "2026-05-02")], { on: "2026-05-02" })] }, { start: "2026-05-01", end: "2026-05-31" });
    expect([may.statements[2].earned_cents, may.statements[2].brought_forward_cents, may.statements[2].due_cents]).toEqual([20000, -12000, 8000]);
    expect(may.statements[1].carried_into).toBe("st2");
    expect(totals(may, openBook(may), "cad", null).outstanding).toBe(8000);
  });
  it("what is closed plus what is open always equals the records, whatever changes", () => {
    let seed = 5;
    const rnd = (m: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % m;
    for (let round = 0; round < 60; round++) {
      let s = source([], [agreement(A, TIERS), agreement(B, pct(4321))]);
      for (const month of ["03", "04", "05"]) {
        const add = Array.from({ length: 4 }, (_, i) => { const id = `${round}-${month}-${i}`; const on = `2026-${month}-${10 + rnd(18)}`; const g = 100 + rnd(400000);
          return visit(id, [pay(`p${id}`, g, on), ...(rnd(3) === 0 ? [refund(`r${id}`, `p${id}`, 1 + rnd(g), `2026-${month}-28`)] : [])], { on, ...said(rnd(2) ? [{ who: A, minutes: 1 + rnd(60) }, { who: B, minutes: 1 + rnd(60) }] : [{ who: rnd(2) ? A : B, minutes: 30 }]) }); });
        s = { ...s, visits: [...s.visits.map((v) => (rnd(4) === 0 ? { ...v, ...said([{ who: rnd(2) ? A : B, minutes: 30 }]) } : v)), ...add] };
        for (const who of [A, B]) s = close(s, { start: `2026-${month}-01`, end: `2026-${month}-${month === "04" ? "30" : "31"}` }, who);
      }
      const truth = workOut({ visits: s.visits, agreements: s.agreements, currency: "cad" });
      const book = openBook(s);
      for (const who of [A, B]) expect(book.entries.filter((e) => e.practitioner === who && !e.pending).reduce((t, e) => t + e.amount, 0)).toBe(owed(truth, who));
    }
  });
  it("a record that turns unclear never takes finalized pay back; the owner's answer does", () => {
    const closed = close(source([visit("v", [pay("p", 30000)])], [...ags, agreement(B, pct(5000))]));
    const two = [{ who: A, minutes: 60 }, { who: B, minutes: null }];
    for (const [x, reason] of [
      [{ chart: two }, "minutes_missing"], [{ chart: [] }, "no_chart"], [{ chart: [{ who: B, minutes: 60 }] }, "confirm_people"], [{ booked: B, chart: [{ who: B, minutes: 60 }] }, "confirm_people"],
      [{ refund_unclear: true }, "refund_unclear"], [{ status: "cancelled" }, "not_done"], [{ status: "confirmed" }, "not_done"], [{ events: [pay("p", 30000), pay("u", 100, "2026-04-02", { currency: "usd" })] }, "money_unclear"],
    ] as [Partial<Visit>, string][]) {
      const now = { ...closed, visits: [visit("v", [pay("p", 30000)], x)] };
      const book = openBook(now);
      expect([reason, book.reviews.map((r) => r.reason), [...book.held], book.entries.filter((e) => !e.statement).length]).toEqual([reason, [reason], ["v"], 0]);
    }
    const answered = { ...closed, visits: [visit("v", [pay("p", 30000)], said([{ who: B, minutes: 60 }]))] };
    const open = openBook(answered);
    expect(open.entries.filter((e) => !e.statement).map((e) => [e.practitioner, e.amount])).toEqual([[B, 15000], [A, -12000]]);
    expect(open.held.size).toBe(0);
  });
  it("a set amount for a free visit is owed in the studio's own currency only", () => {
    const s = source([visit("v", [])], [agreement(A, { type: "fixed", cents: 2500, earned: "completed" })]);
    expect([totals(s, openBook(s), "cad", null).commission, totals(s, openBook(s), "usd", null).commission]).toEqual([2500, 0]);
    expect(openBook({ ...s, currency: null }).entries).toEqual([]);
  });
  it("a bonus stays apart from what was earned and an undo cancels it", () => {
    const adjust = (id: string, amount_cents: number, reverses_id: string | null = null) => ({ id, practitioner_id: A, currency: "cad" as const, kind: "bonus" as const, amount_cents, on: "2026-03-15", reason: "Extra Saturday", reverses_id, created_at: "2026-03-15T10:00:00Z" });
    const s = source([visit("v", [pay("p", 30000)])], ags, { adjustments: [adjust("x", 5000)] });
    const d = draftStatement(s, openBook(s), A, "cad", MARCH);
    expect([d.earned, d.adjustments, d.due]).toEqual([12000, 5000, 17000]);
    const closed = close(s);
    const undone = { ...closed, adjustments: [...closed.adjustments, adjust("y", -5000, "x")] };
    expect(draftStatement(undone, openBook(undone), A, "cad", APRIL).due).toBe(-5000);
  });
});

describe("found by the second independent review", () => {
  const forty = [agreement(A, pct(4000)), agreement(B, pct(5000))];
  const paidOff = (s: Source): Source => ({ ...s, statements: s.statements.map((x) => (x.due_cents > 0 ? { ...x, payment: { id: "x", amount_cents: x.due_cents, paid_on: "2026-04-01", method: "cash" as const } } : x)) });

  it("a month with nothing in it doesn't lock the months after it", () => {
    const s = close(source([visit("v", [pay("p", 10000)]), visit("w", [pay("q", 20000, "2026-05-02")], { on: "2026-05-02" })], forty, { today: "2026-06-24" }));
    const p = nextPeriod(s, openBook(s), A, "cad");
    expect(p).toEqual({ start: "2026-05-01", end: "2026-05-31" });
    const d = draftStatement(s, openBook(s), A, "cad", p);
    expect([d.period, d.due]).toEqual([p, 8000]);
    const done = close(s, p);
    expect(nextPeriod(done, openBook(done), A, "cad")).toEqual({ start: "2026-06-01", end: "2026-06-30" });
  });
  it("after closing up to today, the next one starts tomorrow", () => {
    const s = close(source([visit("v", [pay("p", 10000, "2026-05-02")], { on: "2026-05-02" })], forty), { start: "2026-05-01", end: "2026-05-15" });
    expect(nextPeriod(s, openBook(s), A, "cad")).toEqual({ start: "2026-05-16", end: "2026-05-31" });
  });
  it("a practitioner's own amounts always equal the owner's, even when a finalized visit's chart changes or goes", () => {
    const s = paidOff(close(source([visit("v", [pay("p", 10000)]), visit("w", [pay("q", 5000)], said([{ who: A, minutes: 20 }, { who: B, minutes: 40 }]))], forty)));
    for (const x of [{}, { chart: [{ who: B, minutes: 60 }] }, { chart: [] }, { status: "confirmed" }] as Partial<Visit>[]) {
      const now = { ...s, visits: [{ ...s.visits[0], ...x }, s.visits[1]] };
      const all = openBook(now), mine = ownPart(now, A);
      expect(totals(mine.source, mine.book, "cad", null)).toEqual(totals(now, all, "cad", null, A));
      expect(mine.book.entries.map((e) => [e.key, e.amount, e.statement])).toEqual(all.entries.filter((e) => e.practitioner === A).map((e) => [e.key, e.amount, e.statement]));
      expect(totals(mine.source, mine.book, "cad", null).outstanding).toBe(0);
    }
  });
  it("what leaves the server for one person says nothing about a colleague or a client", () => {
    const s = source([visit("w", [pay("q", 30000)], { ...said([{ who: A, minutes: 20 }, { who: "colleague", minutes: 41 }]), client_id: "client-1" }), visit("x", [pay("r", 7777)], { booked: "colleague", chart: [{ who: "colleague", minutes: 60 }] })], [...forty, agreement("colleague", pct(4321))]);
    const mine = ownPart(s, A);
    expect(JSON.stringify({ ...mine, book: { ...mine.book, held: [...mine.book.held], closedThrough: [...mine.book.closedThrough] } })).not.toMatch(/colleague|client-1|30000|4321|7777|\b41\b|\b61\b/);
    expect(mine.book.entries[0].amount).toBe(percentOf(allocate(30000, [20, 41])[0], 4000));
  });
  it("one person's negative balance never hides what another is owed", () => {
    const s = paidOff(close(source([visit("v", [pay("p", 300000)])], forty)));
    const now = { ...s, visits: [visit("v", [pay("p", 300000), refund("r", "p", 300000, "2026-04-02")]), visit("w", [pay("q", 40000)], { booked: B, chart: [{ who: B, minutes: 60 }] })] };
    const t = totals(now, openBook(now), "cad", null);
    expect([t.outstanding, t.overpaid]).toEqual([20000, 120000]);
    expect(byPerson(now, openBook(now), "cad", openBook(now).entries, { start: "2026-01-01", end: "2026-12-31" }).map((r) => [r.id, r.outstanding, r.overpaid])).toEqual([[A, 0, 120000], [B, 20000, 0]]);
  });
  it("a shorter temporary rate replaces the longer one, and the rate before both returns", () => {
    const v = (version: number, bps: number, effective_from: string, effective_to: string | null = null) => agreement(A, pct(bps), { version, effective_from, effective_to });
    const ags = [v(1, 4000, "2026-01-01"), v(2, 5000, "2026-12-01", "2026-12-31"), v(3, 5000, "2026-12-01", "2026-12-15")];
    const rate = (day: string) => (agreementOn(ags, A, day)?.rules[0].pay as { bps: number }).bps;
    expect([rate("2026-11-30"), rate("2026-12-10"), rate("2026-12-20")]).toEqual([4000, 5000, 4000]);
    expect(ags.map((a) => replacedBy(ags, a)?.version ?? null)).toEqual([null, 3, null]);
  });
  it("someone can go back to the rate for everyone", () => {
    const ags = [agreement(null, pct(3000)), agreement(A, pct(4000)), agreement(A, { type: "studio" }, { version: 2, effective_from: "2026-03-01" })];
    expect([agreementOn(ags, A, "2026-02-01"), agreementOn(ags, A, "2026-03-10")].map((a) => a?.id)).toEqual([ags[1].id, ags[0].id]);
    expect(owed(run([visit("v", [pay("p", 10000)])], ags))).toBe(3000);
    expect(ruleProblems([everything({ type: "studio" })])).toEqual([]);
    expect(ruleProblems([everything({ type: "studio" }), { id: "x", for: { services: ["s"] }, pay: pct(1) }])).toHaveLength(1);
  });
  it("a past visit with money that was never marked finished is raised, and stays pending", () => {
    const s = source([visit("v", [pay("p", 10000)], { status: "confirmed" }), visit("w", [pay("q", 10000)], { status: "confirmed", on: "2026-05-15" })], forty);
    const b = openBook(s);
    expect(b.reviews).toEqual([{ visit: "v", reason: "not_done" }]);
    expect(sums(b.entries)).toMatchObject({ commission: 0, pending: 8000 });
  });
  it("a set amount with no currency to pay it in is raised instead of dropped", () => {
    const s = source([visit("v", [])], [agreement(A, { type: "fixed", cents: 2500, earned: "completed" })], { currency: null });
    expect(openBook(s).reviews).toEqual([{ visit: "v", reason: "no_currency" }]);
  });
  it("money counted for the first time after a statement doesn't claim it was counted before", () => {
    const s = close(source([visit("v", [pay("p", 10000)])], forty));
    const late = { ...s, visits: [...s.visits, visit("w", [pay("q", 5000, "2026-03-20")])] };
    const e = openBook(late).entries.find((x) => x.key.startsWith("q"))!;
    expect(entrySteps(e)).toEqual(["Counted now: $20.00", "For 2026-03-20. The statement for that day was already final, so it goes in this one"]);
  });
});

describe("two currencies are never added", () => {
  it("keeps CAD and USD apart in every total", () => {
    const s = source([visit("v", [pay("p", 10000)]), visit("w", [pay("q", 20000, "2026-03-10", { currency: "usd" })])], [agreement(A, pct(5000))]);
    const b = openBook(s);
    expect([totals(s, b, "cad", null).commission, totals(s, b, "usd", null).commission]).toEqual([5000, 10000]);
  });
});

describe("pay periods", () => {
  it("finds the period for any day", () => {
    expect(periodOf("2028-02-10", "month", "2024-01-01")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
    expect(periodOf("2026-03-16", "half_month", "2024-01-01")).toEqual({ start: "2026-03-16", end: "2026-03-31" });
    expect(periodOf("2026-03-10", "week", "2024-01-01")).toEqual({ start: "2026-03-09", end: "2026-03-15" });
    expect(periodOf("2023-12-31", "two_weeks", "2024-01-01")).toEqual({ start: "2023-12-18", end: "2023-12-31" });
    expect(shiftPeriod({ start: "2026-01-01", end: "2026-01-31" }, "month", "2024-01-01", -1)).toEqual({ start: "2025-12-01", end: "2025-12-31" });
    expect(periodLabel({ start: "2026-03-01", end: "2026-03-31" })).toBe("March 2026");
  });
});
