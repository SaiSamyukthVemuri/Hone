import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOOKINGS_NOW, CA, STUDIO, US, WITH_BOOKINGS, fakeSupabase, syntheticMonth, type Region, type Rows } from "../finance/fixtures/synthetic-month";

const h = vi.hoisted(() => ({ rows: {} as Rows, region: null as unknown as Region, reads: [] as string[], broken: null as string | null, gate: true, unpaid: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => counting() }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/dashboard/unpaid-attention", () => ({ loadUnpaidAttention: h.unpaid }));
vi.mock("@/lib/dashboard/unpaid-gate", () => ({ dashboardUnpaidEnabled: () => h.gate }));

import { localDateString } from "@/lib/booking/tz";
import { loadPracticeMoneyFigures } from "@/lib/finance/practice-money";
import { loadOutstanding } from "@/lib/practice-finance/outstanding-read";
import { owedByClient, owedTotal, withPayments, type OwedVisit } from "@/lib/practice-finance/outstanding";
import { overviewRange, scopePeriod, serviceTotals, visitsIn } from "@/lib/practice-finance/service-book";
import { loadServiceBook, MAX_BOOK_VISITS } from "@/lib/practice-finance/service-book-read";

function counting() {
  const db = fakeSupabase(() => h.rows) as { from: (t: string) => Record<string, unknown> };
  return {
    from: (table: string) => {
      h.reads.push(table);
      if (table !== h.broken) return db.from(table);
      const q: Record<string, unknown> = new Proxy({}, { get: (_t, k) => (k === "then" ? (ok: (v: unknown) => void) => ok({ data: null, error: { message: "down" } }) : () => q) });
      return q;
    },
  };
}
const who = (role = "owner") => ({ practitioner: { id: "p1", role }, studio: { id: STUDIO, name: "Synthetic", timezone: h.region.timezone } });
const today = () => localDateString(new Date(), h.region.timezone);

beforeEach(() => {
  vi.useFakeTimers({ now: BOOKINGS_NOW, toFake: ["Date"] });
  Object.assign(h, { region: CA, rows: syntheticMonth(CA, WITH_BOOKINGS), reads: [], broken: null, gate: true });
  h.unpaid.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

describe("reading the service value of a range", () => {
  it.each([["Canadian studio", CA], ["US studio", US]] as const)("gives the figures the Financials page gives: %s", async (_n, region) => {
    Object.assign(h, { region, rows: syntheticMonth(region, WITH_BOOKINGS) });
    const read = await loadServiceBook(who(), region.currency, overviewRange(today()));
    if (!read.ok) throw new Error(read.reason);
    for (const scope of ["today", "week", "month"] as const) {
      const theirs = await loadPracticeMoneyFigures(STUDIO, region.timezone, scope, { viewerIsOwner: true });
      const mine = serviceTotals(visitsIn(read.book, scopePeriod(today(), scope))!);
      expect([scope, mine.booked.cents, mine.completed.cents]).toEqual([scope, theirs.bookedValueCents, theirs.completedValueCents]);
    }
    expect(read.book.visits.find((v) => v.id === "todayDone")).toMatchObject({ practitioner: "Practitioner Two", bucket: "completed" });
  });

  it("the first load is five reads or fewer for a month of visits", async () => {
    await loadServiceBook(who(), "cad", overviewRange(today()));
    expect([...h.reads].sort()).toEqual(["appointment_settlements", "appointments", "practitioners", "sale_tax_lines", "visit_bills"]);
  });

  it("a studio with nothing booked is an empty book, not a failure", async () => {
    h.rows = syntheticMonth(CA, []);
    const read = await loadServiceBook(who(), "cad", overviewRange(today()));
    expect(read).toMatchObject({ ok: true, book: { visits: [] } });
    expect([...h.reads].sort()).toEqual(["appointments", "practitioners"]);
  });

  it("pages past the row limit and says when there are too many visits to add up", async () => {
    const one = h.rows.appointments[0]!;
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...one, id: `v${String(i).padStart(5, "0")}`, status: "cancelled", starts_at: "2026-11-26T15:00:00.000Z" }));
    h.rows = { ...h.rows, appointments: many(1203) };
    const read = await loadServiceBook(who(), "cad", overviewRange(today()));
    if (!read.ok) throw new Error(read.reason);
    expect(new Set(read.book.visits.map((v) => v.id)).size).toBe(1203);
    h.rows = { ...h.rows, appointments: many(MAX_BOOK_VISITS + 10) };
    expect(await loadServiceBook(who(), "cad", overviewRange(today()))).toEqual({ ok: false, reason: "too_many" });
  });

  it.each(["appointments", "practitioners", "appointment_settlements", "visit_bills", "sale_tax_lines"])("a failed read of %s is a failure, never a zero", async (table) => {
    h.broken = table;
    expect(await loadServiceBook(who(), "cad", overviewRange(today()))).toEqual({ ok: false, reason: "read_failed" });
  });

  it("nobody but the owner causes a read", async () => {
    for (const role of ["practitioner", "admin", ""]) expect(await loadServiceBook(who(role), "cad", overviewRange(today()))).toEqual({ ok: false, reason: "refused" });
    expect(h.reads).toEqual([]);
  });
});

describe("reading what is owed", () => {
  const item = (id: string, clientId: string, cents: number | null, over: Record<string, unknown> = {}) => ({ appointmentId: id, clientId, clientName: `Client ${clientId}`, endsAt: "2026-11-21T03:30:00.000Z", balance: cents === null ? { kind: "unavailable" } : { kind: "owed", outstandingCents: cents, currency: "cad" }, ...over });

  it("lists each visit on its studio date, across all dates, and counts what could not be checked", async () => {
    h.unpaid.mockResolvedValue({ ok: true, items: [item("a", "1", 5000), item("b", "2", null), item("c", "2", 700, { balance: { kind: "owed", outstandingCents: 700, currency: "usd" } })], notReturned: 0, unlisted: 3, windowDays: null });
    expect(await loadOutstanding(who(), "CAD")).toEqual({ status: "ok", visits: [{ appointmentId: "a", clientId: "1", client: "Client 1", date: "2026-11-20", owedCents: 5000, paidCents: null }], unchecked: 5, complete: true });
    expect(h.unpaid).toHaveBeenCalledWith(expect.objectContaining({ studioId: STUDIO, viewerIsOwner: true, windowDays: null }));
  });

  it("a capped list is never called complete", async () => {
    h.unpaid.mockResolvedValue({ ok: true, items: [item("a", "1", 5000)], notReturned: 1, unlisted: 0, windowDays: null });
    expect(await loadOutstanding(who(), "cad")).toMatchObject({ status: "ok", complete: false });
  });

  it("the switch, the owner check and a failed read each say what is true", async () => {
    h.gate = false;
    expect(await loadOutstanding(who(), "cad")).toEqual({ status: "off" });
    h.gate = true;
    expect(await loadOutstanding(who("practitioner"), "cad")).toEqual({ status: "failed" });
    expect(h.unpaid).not.toHaveBeenCalled();
    h.unpaid.mockRejectedValue(new Error("down"));
    expect(await loadOutstanding(who(), "cad")).toEqual({ status: "failed" });
    h.unpaid.mockResolvedValue({ ok: false });
    expect(await loadOutstanding(who(), "cad")).toEqual({ status: "failed" });
  });
});

describe("what is owed, by client", () => {
  const visit = (appointmentId: string, clientId: string, owedCents: number, date = "2026-11-20"): OwedVisit => ({ appointmentId, clientId, client: `Client ${clientId}`, date, owedCents, paidCents: null });
  const visits = [visit("a", "1", 3000), visit("b", "2", 9000), visit("c", "1", 4000, "2026-11-02"), visit("d", "3", 9000)];

  it("the clients add up to the total and the visits to each client, most owed first", () => {
    const by = owedByClient(visits);
    expect(by.map((c) => [c.clientId, c.owedCents, c.visits.map((v) => v.appointmentId)])).toEqual([["2", 9000, ["b"]], ["3", 9000, ["d"]], ["1", 7000, ["c", "a"]]]);
    expect(by.reduce((n, c) => n + c.owedCents, 0)).toBe(owedTotal(visits));
  });

  it("money already received comes from the Statement, and stays unknown when that month is not loaded in full", () => {
    const month = (m: string, status: "exact" | "month_only" | "unavailable") => ({ month: m, status, totals: null });
    const entry = { appointmentId: "a", date: "2026-11-20", practitioner: "", grossCollectedCents: 2500, refundsCents: 500, netCollectedCents: 2000, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: null, taxCollectedCents: null };
    const paid = withPayments([...visits, visit("e", "4", 100, "2024-01-05"), visit("f", "4", 100, "2026-10-05"), { ...visit("g", "4", 100), paidCents: 50 }], { months: [month("2026-11", "exact"), month("2026-10", "month_only")], entries: [entry] });
    expect(paid.map((v) => [v.appointmentId, v.paidCents])).toEqual([["a", 2000], ["b", 0], ["c", 0], ["d", 0], ["e", null], ["f", null], ["g", 50]]);
  });
});
