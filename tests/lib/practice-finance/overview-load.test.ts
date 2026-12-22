import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHICAGO, KIT_STUDIO, dayBefore, instant, kitDatabase, studioKit, type Rows, type Traffic } from "../finance/fixtures/studio-kit";

const h = vi.hoisted(() => ({ rows: {} as Rows, traffic: { queries: 0, running: 0, peak: 0 } as Traffic, broken: (() => false) as (table: string, from: number) => boolean }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => kitDatabase(() => h.rows, h.traffic, (t, from) => h.broken(t, from)) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => kitDatabase(() => h.rows, h.traffic, (t, from) => h.broken(t, from)) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/dashboard/unpaid-gate", () => ({ dashboardUnpaidEnabled: () => true }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "US", currency: "usd" } }) }));

import { limited } from "@/lib/practice-finance/limited";
import { owedTotal } from "@/lib/practice-finance/outstanding";
import { loadOutstanding } from "@/lib/practice-finance/outstanding-read";
import { loadServiceBook } from "@/lib/practice-finance/service-book-read";

const NOW = instant("2026-12-31 14:00", CHICAGO.timezone);
const who = { practitioner: { id: "prac-a", role: "owner" }, studio: { id: KIT_STUDIO, name: "Synthetic", timezone: CHICAGO.timezone } };
const visits = (count: number, aDay: number, method: (n: number) => string, at = (n: number) => String(7 + (n % aDay)).padStart(2, "0") + ":10") => {
  const k = studioKit(CHICAGO);
  for (let n = 0; n < count; n += 1) { const id = "v" + n; k.visit(id, dayBefore("2026-12-30", Math.floor(n / aDay)) + " " + at(n), "s30"); k.settle(id, method(n), 6500); }
  return k.rows;
};
const reset = () => Object.assign(h.traffic, { queries: 0, running: 0, peak: 0 });

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); reset(); h.broken = () => false; });
afterEach(() => { vi.useRealTimers(); });

describe("the reads Overview adds stay small", () => {
  it("a year of 1,500 completed visits never has more than eight reads running", async () => {
    h.rows = visits(1500, 5, () => "paid_cash");
    const read = await loadServiceBook(who, "usd", { start: "2026-01-01", end: "2026-12-31" }, NOW);
    expect(read.ok && read.book.visits.length).toBe(1500);
    expect(h.traffic.queries).toBeGreaterThan(30);
    expect(h.traffic.peak).toBeLessThanOrEqual(8);
  });

  it("balances of 1,500 finished visits are read a few at a time", async () => {
    h.rows = visits(1500, 5, () => "paid_cash");
    expect(await loadOutstanding(who, "usd", NOW)).toEqual({ status: "ok", visits: [], unchecked: 0, complete: true });
    expect(h.traffic.peak).toBeLessThanOrEqual(15);
  });
});

describe("balances read in windows", () => {
  it("every visit that owes is listed once, whatever the size of the studio", async () => {
    for (const count of [0, 1, 159, 160, 161, 320, 473]) {
      h.rows = visits(count, 9, () => "still_owes");
      const read = await loadOutstanding(who, "usd", NOW);
      if (read.status !== "ok") throw new Error("not available");
      expect([count, read.complete, new Set(read.visits.map((v) => v.appointmentId)).size, read.visits.length, owedTotal(read.visits)]).toEqual([count, true, count, count, count * 6500]);
    }
  });

  it("visits that end at the same minute are neither lost nor counted twice", async () => {
    h.rows = visits(400, 80, () => "still_owes", () => "10:00");
    const read = await loadOutstanding(who, "usd", NOW);
    expect(read.status === "ok" && [read.complete, read.visits.length, new Set(read.visits.map((v) => v.appointmentId)).size]).toEqual([true, 400, 400]);
  });

  it("a visit completed before its end time is not past yet, so it is not listed", async () => {
    const k = studioKit(CHICAGO);
    k.visit("now", "2026-12-31 13:45", "s30"); k.settle("now", "still_owes", 6500);
    h.rows = k.rows;
    expect(await loadOutstanding(who, "usd", NOW)).toEqual({ status: "ok", visits: [], unchecked: 0, complete: true });
  });

  it.each([["the first page of visits", "appointments", 0], ["a later page of visits", "appointments", 1000], ["one window", "appointment_settlements", 0]] as const)("a failure of %s is a failure, never a smaller total", async (_name, table, from) => {
    h.rows = visits(1100, 9, () => "still_owes");
    h.broken = (t, at) => t === table && at >= from;
    expect(await loadOutstanding(who, "usd", NOW)).toEqual({ status: "failed" });
  });
});

describe("running a few jobs at once", () => {
  it("keeps to the limit, keeps every answer, and goes on after a failure", async () => {
    const slot = limited(3);
    let running = 0, peak = 0;
    const job = (i: number) => slot(async () => {
      running += 1; peak = Math.max(peak, running);
      await new Promise((go) => { setTimeout(go, i % 4); });
      running -= 1;
      if (i === 5) throw new Error("job 5");
      return i;
    });
    const done = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => job(i)));
    expect(peak).toBe(3);
    expect(done.map((d) => (d.status === "fulfilled" ? d.value : "failed"))).toEqual(Array.from({ length: 40 }, (_, i) => (i === 5 ? "failed" : i)));
  });
});
