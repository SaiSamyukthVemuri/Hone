import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[] | null>, asked: [] as string[], money: { ok: true, jurisdiction: { country: "US", currency: "usd" } } as unknown, figures: vi.fn(), statementVisits: { ok: true, rows: [] } as unknown, statementMoney: { ok: true, cardRows: [], settlementRows: [], legacyFeeRows: [] } as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => h.money }));
vi.mock("@/lib/finance/practice-money", () => ({ loadPracticeMoneyFigures: h.figures }));
vi.mock("@/lib/finance/statement-money-read", () => ({ readAppointmentsKeyset: async (_: unknown, __: string, scope: unknown) => (h.asked.push("statement " + JSON.stringify(scope)), h.statementVisits), readMoneyForAppointments: async () => h.statementMoney }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      h.asked.push(table);
      const keep: ((row: Record<string, unknown>) => boolean)[] = [];
      let cut: [number, number] = [0, 999];
      const q: Record<string, unknown> = {};
      for (const same of ["select", "order", "returns"]) q[same] = () => q;
      q.eq = (c: string, v: unknown) => (keep.push((r) => r[c] === undefined || r[c] === v), q);
      q.gte = (c: string, v: string) => (keep.push((r) => Date.parse(r[c] as string) >= Date.parse(v)), q);
      q.lt = (c: string, v: string) => (keep.push((r) => Date.parse(r[c] as string) < Date.parse(v)), q);
      q.in = (c: string, v: unknown[]) => (keep.push((r) => v.includes(r[c])), q);
      q.range = (a: number, b: number) => ((cut = [a, b]), q);
      q.then = (done: (r: unknown) => unknown) => {
        const rows = h.tables[table];
        if (table in h.tables && rows === undefined) return Promise.resolve({ data: null, error: null }).then(done);
        return Promise.resolve(rows ? { data: rows.filter((r) => keep.every((k) => k(r))).slice(cut[0], Math.min(cut[1], cut[0] + 999) + 1), error: null } : { data: null, error: { message: "no" } }).then(done);
      };
      return q;
    },
  }),
}));

const { loadBookedAhead, loadWeekSoFar, loadNextWeekCount } = await import("@/lib/finance/booked-ahead");
const { aheadDays, readAheadWeek } = await import("@/lib/booking/reporting-period");
const owner = { viewerIsOwner: true } as const;
const TORONTO = { id: "studio", timezone: "America/Toronto" };
const NOW = new Date("2026-12-25T19:00:00Z");
const visit = (id: string, starts_at: string, over: Record<string, unknown> = {}) => ({ id, studio_id: "studio", client_id: "c-" + id, practitioner_id: "p1", starts_at, status: "confirmed", duration_minutes: 60, client: { name: "Legal " + id, preferred_name: "Client " + id }, service: { name: "Laser", price_cents: 10000 }, ...over });
const load = async (week: "this" | "next" | "after", now = NOW, studio = TORONTO) => {
  const r = await loadBookedAhead(studio, week, owner, now);
  if (!r.ok) throw new Error("not read");
  return r;
};

beforeEach(() => {
  h.tables = { appointments: [], client_pricing: [], practitioners: [{ id: "p1", display_name: "Ana" }, { id: "p2", display_name: "Bo" }] };
  h.asked = [];
  h.money = { ok: true, jurisdiction: { country: "US", currency: "usd" } };
  h.figures.mockReset().mockResolvedValue({ completedValueCents: 30000, completedWithoutPrice: 1 });
  h.statementVisits = { ok: true, rows: [] };
  h.statementMoney = { ok: true, cardRows: [], settlementRows: [], legacyFeeRows: [] };
});

describe("the days ahead", () => {
  it("use the calendar's own week, from Sunday, also over New Year", () => {
    expect(aheadDays("2026-12-25", "next")).toEqual(["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(aheadDays("2026-12-25", "this")).toEqual(["2026-12-25", "2026-12-26"]);
    expect(aheadDays("2026-12-25", "after")[0]).toBe("2027-01-03");
    expect(aheadDays("2026-12-27", "next")[0]).toBe("2027-01-03");
  });
  it("start with next week for anything unknown in the address", () => {
    for (const bad of [undefined, "", "toString", "NEXT"]) expect(readAheadWeek(bad)).toBe("next");
    expect(readAheadWeek(["after", "this"])).toBe("after");
  });
});

describe("next week's booked value", () => {
  it("adds confirmed appointments only, by day in the studio's time zone", async () => {
    h.tables.appointments = [
      visit("a", "2026-12-27T05:00:00Z"), visit("late", "2027-01-03T04:59:00Z"), visit("before", "2026-12-27T04:59:00Z"), visit("after", "2027-01-03T05:00:00Z"),
      visit("done", "2026-12-28T15:00:00Z", { status: "completed" }), visit("off", "2026-12-28T15:00:00Z", { status: "cancelled" }), visit("missed", "2026-12-28T15:00:00Z", { status: "no_show" }),
    ];
    const { ahead, currency } = await load("next");
    expect([ahead.visits, ahead.cents, currency]).toEqual([2, 20000, "usd"]);
    expect(ahead.days.map((d) => [d.date.slice(5), d.visits, d.cents])).toEqual([["12-27", 1, 10000], ["12-28", 0, 0], ["12-29", 0, 0], ["12-30", 0, 0], ["12-31", 0, 0], ["01-01", 0, 0], ["01-02", 1, 10000]]);
    expect(ahead.days[0]!.list[0]!.clientName).toBe("Client a");
    expect([ahead.minutes, ahead.days[0]!.minutes, ahead.days[1]!.minutes]).toEqual([120, 60, 0]);
  });
  it("keeps every day right when the clocks change", async () => {
    h.tables.appointments = [visit("sat", "2027-03-14T04:30:00Z"), visit("sun", "2027-03-14T05:00:00Z"), visit("end", "2027-03-21T03:59:00Z"), visit("over", "2027-03-21T04:00:00Z")];
    const { ahead } = await load("next", new Date("2027-03-10T15:00:00Z"));
    expect(ahead.days.filter((d) => d.visits > 0).map((d) => [d.date, d.list.map((v) => v.id)])).toEqual([["2027-03-14", ["sun"]], ["2027-03-20", ["end"]]]);
  });
  it("the rest of this week leaves out what has already started", async () => {
    h.tables.appointments = [visit("past", "2026-12-25T18:00:00Z"), visit("soon", "2026-12-25T20:00:00Z")];
    expect((await load("this")).ahead.days.flatMap((d) => d.list.map((v) => v.id))).toEqual(["soon"]);
  });
  it("takes the client's own price, else the service price of today, and names what has none", async () => {
    const at = "2026-12-28T15:00:00Z";
    h.tables.appointments = [visit("own", at), visit("std", at), visit("none", at, { service: { name: "Laser", price_cents: null } }), visit("gone", at, { service: null }), visit("free", at, { service: { name: "Talk", price_cents: 0 } }), visit("two", at)];
    const own = (client_id: string, price_cents: number, effective_from = "2026-01-01") => ({ client_id, service_name: "laser", price_cents, notes: null, effective_from });
    h.tables.client_pricing = [own("c-own", 7500), own("c-std", 1, "2027-06-01"), own("c-two", 100), own("c-two", 200)];
    const { ahead } = await load("next");
    expect([ahead.visits, ahead.cents, ahead.withoutPrice]).toEqual([6, 17500, 3]);
    expect(Object.fromEntries(ahead.days[1]!.list.map((v) => [v.id, v.price]))).toEqual({
      own: { known: true, cents: 7500 }, std: { known: true, cents: 10000 }, free: { known: true, cents: 0 },
      none: { known: false, why: "none" }, gone: { known: false, why: "none" }, two: { known: false, why: "unclear" },
    });
  });
  it("asks for the client's own price on the day of the visit, as the charge will", async () => {
    h.tables.appointments = [visit("early", "2026-12-28T04:30:00Z", { client_id: "c" }), visit("late", "2026-12-28T15:00:00Z", { client_id: "c" })];
    h.tables.client_pricing = [{ client_id: "c", service_name: "Laser", price_cents: 7500, notes: null, effective_from: "2026-12-28" }];
    const { ahead } = await load("next");
    expect(ahead.days.slice(0, 2).map((d) => [d.date, d.cents])).toEqual([["2026-12-27", 10000], ["2026-12-28", 7500]]);
  });
  it("a visit without a length leaves the hours unknown", async () => {
    h.tables.appointments = [visit("x", "2026-12-28T15:00:00Z"), visit("y", "2026-12-28T17:00:00Z", { duration_minutes: null })];
    const { ahead } = await load("next");
    expect([ahead.minutes, ahead.cents]).toEqual([null, 20000]);
  });
  it("a day whose appointments all lack a price has no amount, never zero", async () => {
    h.tables.appointments = [visit("x", "2026-12-28T15:00:00Z", { service: null })];
    const { ahead } = await load("next");
    expect([ahead.cents, ahead.days[1]!.cents, ahead.days[0]!.cents]).toEqual([null, null, 0]);
  });
  it("reads more than 1,000 appointments, and names who gives each", async () => {
    h.tables.appointments = Array.from({ length: 2300 }, (_, i) => visit(String(i).padStart(5, "0"), "2026-12-29T15:00:00Z"));
    const many = await load("next");
    expect([many.ahead.visits, many.ahead.cents, [...many.practitioners.values()]]).toEqual([2300, 23000000, ["Ana"]]);
    h.tables.appointments = [visit("a", "2026-12-29T15:00:00Z"), visit("b", "2026-12-29T16:00:00Z", { practitioner_id: "p2" })];
    expect([...(await load("next")).practitioners.values()]).toEqual(["Ana", "Bo"]);
  });
  it.each(["appointments", "client_pricing"])("a failed read of %s gives no amount at all", async (table) => {
    h.tables.appointments = [visit("a", "2026-12-29T15:00:00Z")];
    h.tables[table] = null;
    expect(await loadBookedAhead(TORONTO, "next", owner, NOW)).toEqual({ ok: false, days: aheadDays("2026-12-25", "next") });
  });
  it("a currency that could not be read gives no amount, a currency not set gives no currency", async () => {
    h.money = { ok: false, reason: "read_failed" };
    expect((await loadBookedAhead(TORONTO, "next", owner, NOW)).ok).toBe(false);
    h.money = { ok: false, reason: "missing" };
    expect((await load("next")).currency).toBeNull();
  });
});

describe("this week so far", () => {
  it("shows completed services and money received as two figures, for the whole calendar week", async () => {
    h.statementVisits = { ok: true, rows: [{ id: "a", practitionerId: "p1", startsAt: "2026-12-22T15:00:00Z" }] };
    h.statementMoney = { ok: true, cardRows: [], settlementRows: [{ appointmentId: "a", method: "paid_cash", amountCents: 12000, currency: "usd", quotedAmountCents: null }, { appointmentId: "a", method: "paid_cash", amountCents: 5000, currency: "cad", quotedAmountCents: null }], legacyFeeRows: [] };
    expect(await loadWeekSoFar(TORONTO, "usd", owner, NOW)).toEqual({ completed: { cents: 30000, withoutPrice: 1 }, collected: { cents: 12000, toCheck: 1 } });
    expect(h.asked).toEqual(['statement {"startUtc":"2026-12-20T05:00:00.000Z","endUtc":"2026-12-27T05:00:00.000Z"}']);
    expect(h.figures).toHaveBeenCalledWith("studio", "America/Toronto", "week", owner, NOW);
  });
  it("uses the same Toronto week for completed value and collections across Sunday midnight", async () => {
    const before = new Date("2027-03-14T04:59:59.999Z");
    await loadWeekSoFar(TORONTO, "cad", owner, before);
    expect(h.asked).toEqual(['statement {"startUtc":"2027-03-07T05:00:00.000Z","endUtc":"2027-03-14T05:00:00.000Z"}']);
    expect(h.figures).toHaveBeenCalledWith("studio", "America/Toronto", "week", owner, before);
  });
  it("applies full and partial refunds once to the original visits and excludes waived amounts", async () => {
    const row = { practitionerId: "p1", startsAt: "2026-12-22T15:00:00Z" };
    h.statementVisits = { ok: true, rows: ["a", "b", "c"].map((id) => ({ id, ...row })) };
    h.statementMoney = {
      ok: true,
      cardRows: [{ appointmentId: "a", amountCents: 2200, currency: "usd", chargeReason: "session_payment", status: "succeeded", stripeLivemode: true, refundStatus: "succeeded", refundAmountCents: 2200, providerRefundStatus: "succeeded", stripeRefundId: "re_1", cumulativeFullRefundVerified: true }],
      settlementRows: [
        { appointmentId: "b", method: "paid_cash", amountCents: 13000, currency: "usd" },
        { appointmentId: "b", method: "partial_refund", amountCents: 2500, currency: "usd" },
        { appointmentId: "c", method: "waived", amountCents: 4000, currency: "usd" },
      ],
      legacyFeeRows: [],
    };
    expect((await loadWeekSoFar(TORONTO, "usd", owner, NOW)).collected).toEqual({ cents: 10500, refunds: { paid: 15200, returned: 4700 }, toCheck: 0 });
    h.statementVisits = { ok: true, rows: [{ id: "b", ...row }] };
    expect((await loadWeekSoFar(TORONTO, "usd", owner, NOW)).collected).toBeNull();
  });
  it("a figure that could not be read is missing, and the other one stays", async () => {
    h.statementMoney = { ok: false };
    expect(await loadWeekSoFar(TORONTO, "usd", owner, NOW)).toMatchObject({ completed: { cents: 30000 }, collected: null });
    h.figures.mockRejectedValue(new Error("no"));
    expect(await loadWeekSoFar(TORONTO, null, owner, NOW)).toEqual({ completed: null, collected: null });
  });
});

it("refuses anybody but the owner before any read", async () => {
  await expect(loadBookedAhead(TORONTO, "next", { viewerIsOwner: false } as never, NOW)).rejects.toThrow("owner-only");
  await expect(loadWeekSoFar(TORONTO, "usd", { viewerIsOwner: false } as never, NOW)).rejects.toThrow("owner-only");
  expect(h.asked).toEqual([]);
});

describe("the covered dashboard summary", () => {
  it("counts only this studio and confirmed next-week appointments across pages without reading money", async () => {
    const at = "2026-12-29T15:00:00Z";
    h.tables.appointments = [
      ...Array.from({ length: 2050 }, (_, i) => visit(String(i), at)),
      visit("other", at, { studio_id: "other" }), visit("old", "2026-12-26T14:00:00Z"),
      visit("gone", at, { status: "cancelled" }),
    ];
    expect(await loadNextWeekCount(TORONTO, owner, NOW)).toEqual({ visits: 2050, minutes: 123000 });
    expect(new Set(h.asked)).toEqual(new Set(["appointments"]));
  });
  it("refuses other roles before any read", async () => {
    await expect(loadNextWeekCount(TORONTO, { viewerIsOwner: false } as never, NOW)).rejects.toThrow("owner-only");
    expect(h.asked).toEqual([]);
  });
  it("keeps a genuine empty week distinct from a missing response", async () => {
    expect(await loadNextWeekCount(TORONTO, owner, NOW)).toEqual({ visits: 0, minutes: 0 });
    Object.assign(h.tables, { appointments: undefined });
    await expect(loadNextWeekCount(TORONTO, owner, NOW)).rejects.toThrow("Incomplete projection");
    expect((await loadBookedAhead(TORONTO, "next", owner, NOW)).ok).toBe(false);
  });
  it("never substitutes a service price if the price response is missing or truncated", async () => {
    h.tables.appointments = [visit("a", "2026-12-29T15:00:00Z")];
    Object.assign(h.tables, { client_pricing: undefined });
    expect((await loadBookedAhead(TORONTO, "next", owner, NOW)).ok).toBe(false);
    h.tables.client_pricing = Array.from({ length: 1000 }, () => ({ client_id: "c-a" }));
    expect((await loadBookedAhead(TORONTO, "next", owner, NOW)).ok).toBe(false);
  });
  it("refuses to double count repeated rows", async () => {
    const row = visit("a", "2026-12-29T15:00:00Z");
    h.tables.appointments = [row, row];
    expect(await loadNextWeekCount(TORONTO, owner, NOW)).toBeNull();
    expect((await loadBookedAhead(TORONTO, "next", owner, NOW)).ok).toBe(false);
  });
  it("keeps unknown durations and overflowing values out of the totals", async () => {
    const { sumOf, bookedMinutes } = await import("@/lib/finance/booked-ahead-model");
    expect(bookedMinutes([{ minutes: -1 }])).toBeNull();
    expect(bookedMinutes([{ minutes: 0 }])).toBeNull();
    const row = { id: "a", startsAt: "2026-12-29T15:00:00Z", clientName: "Example", serviceName: null, practitionerId: null, minutes: 10, price: { known: true as const, cents: Number.MAX_SAFE_INTEGER } };
    expect(() => sumOf([row, row])).toThrow("Invalid projected value");
  });
});
