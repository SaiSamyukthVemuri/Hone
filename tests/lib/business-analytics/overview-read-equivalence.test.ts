import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
import { NOW, STUDIO, studio, studioClient, synthetic, table } from "./helpers-synthetic-studio";
type Clients = { sort: "spend"; chip: "all"; page: number };
const load = async (client: SupabaseClient, strategy: "shared" | "separate", raw: Record<string, string> = {}, clients?: Clients) => {
  const { loadOverview } = await import("@/lib/business-analytics/server/overview-read");
  return loadOverview({ role: "owner" }, studio, "cad", raw, { strict: false, appointmentReads: strategy, ...(clients ? { clients } : {}) }, NOW, client);
};
const PERIODS: Array<[string, Record<string, string>]> = [
  ["month to date (default)", {}],
  ["previous month", { period: "previous_month" }],
  ["year to date", { period: "year_to_date" }],
  ["custom range, preceding comparison", { period: "custom", from: "2026-06-01", to: "2026-07-31" }],
  ["custom range, same dates last year", { period: "custom", from: "2026-06-01", to: "2026-07-31", compare: "same_dates_last_year" }],
  ["one practitioner", { practitioner: "pr-2" }],
];
describe("the five appointment sets: the shared read cuts exactly the rows the separate reads returned, in the same order", () => {
  const data = synthetic();
  const instants = ["2026-11-19T18:00:00Z", "2026-05-01T14:00:00Z", "2026-08-15T03:30:00Z", "2027-02-01T00:00:00Z"];
  for (const [label, raw] of PERIODS) {
    for (const nowIso of instants) {
      it(`${label}, now ${nowIso}: current, comparison, history, past and future are row-for-row identical`, async () => {
        const { readSetsShared, readSetsSeparately } = await import("@/lib/business-analytics/server/overview-read");
        const { resolvePeriod } = await import("@/lib/business-analytics/period");
        const { parseOverviewParams } = await import("@/lib/business-analytics/overview-params");
        const { localDateString } = await import("@/lib/booking/tz");
        const now = new Date(nowIso);
        const parsed = parseOverviewParams(raw, { strict: false, practitionerIds: new Set(["pr-1", "pr-2"]) });
        if (!parsed.ok) throw new Error("params");
        const resolved = resolvePeriod({ kind: parsed.params.periodKind, today: localDateString(now, studio.timezone), from: parsed.params.from, to: parsed.params.to, customComparison: parsed.params.compare });
        if (!resolved.ok) return;
        const separate = await readSetsSeparately(studioClient(data).client, STUDIO, studio.timezone, resolved.period, now);
        const shared = await readSetsShared(studioClient(data).client, STUDIO, studio.timezone, resolved.period, now);
        expect(shared).not.toBeNull();
        expect(shared).toEqual(separate);
        expect((shared as NonNullable<typeof shared>).history.ok && (shared as NonNullable<typeof shared>).past.ok).toBe(true);
      });
    }
  }
  it("starts the five separate windows while the first request is still pending", async () => {
    const { readSetsSeparately } = await import("@/lib/business-analytics/server/overview-read");
    const { resolvePeriod } = await import("@/lib/business-analytics/period");
    const resolved = resolvePeriod({ kind: "previous_month", today: "2026-11-19", from: undefined, to: undefined, customComparison: "preceding" });
    if (!resolved.ok) throw new Error("period");
    let release!: () => void;
    const first = new Promise<void>((resolve) => { release = resolve; });
    let started = 0;
    const client = {
      from: vi.fn(() => {
        const query = {
          select: () => query,
          eq: () => query,
          gte: () => query,
          lt: () => query,
          order: () => query,
          limit: () => query,
          then: async (resolve: (page: { data: []; error: null }) => void) => {
            if (++started === 1) await first;
            resolve({ data: [], error: null });
          },
        };
        return query;
      }),
    };
    const pending = readSetsSeparately(client as unknown as SupabaseClient, STUDIO, studio.timezone, resolved.period, NOW);
    try {
      await vi.waitFor(() => expect(started).toBeGreaterThan(0));
      expect(started).toBe(5);
    } finally {
      release();
    }
    expect(Object.values(await pending)).toEqual(Array.from({ length: 5 }, () => ({ ok: true, rows: [] })));
  });

  it("anti-vacuity: across these periods the sets are populated and differ from one another", async () => {
    const { readSetsShared } = await import("@/lib/business-analytics/server/overview-read");
    const { resolvePeriod } = await import("@/lib/business-analytics/period");
    const r = resolvePeriod({ kind: "previous_month", today: "2026-11-19", from: undefined, to: undefined, customComparison: "preceding" });
    if (!r.ok) throw new Error("period");
    const sets = await readSetsShared(studioClient(data).client, STUDIO, studio.timezone, r.period, NOW);
    const n = (x: unknown) => ((x as { ok: true; rows: unknown[] }).rows.length);
    const s = sets as NonNullable<typeof sets>;
    const counts = [n(s.current), n(s.comparison), n(s.history), n(s.past), n(s.future)];
    expect(counts.every((c) => c > 0), JSON.stringify(counts)).toBe(true);
    expect(new Set(counts).size).toBe(5);
  });
});
describe("the Overview read: the shared appointment read returns exactly what the separate reads did", () => {
  const data = synthetic();
  for (const [label, raw] of PERIODS) {
    it(`Overview, ${label}: the whole output is identical`, async () => {
      const separate = await load(studioClient(data).client, "separate", raw);
      const shared = await load(studioClient(data).client, "shared", raw);
      expect(shared).toMatchObject({ access: "granted", ok: true });
      expect(shared).toEqual(separate);
    });
    if (!["month to date (default)", "custom range, preceding comparison"].includes(label)) continue;
    it(`Clients tab (with the lifetime money), ${label}: the whole output is identical`, async () => {
      const clients: Clients = { sort: "spend", chip: "all", page: 1 };
      const separate = await load(studioClient(data).client, "separate", raw, clients);
      const shared = await load(studioClient(data).client, "shared", raw, clients);
      expect(shared).toEqual(separate);
    });
  }
  it("anti-vacuity: the data really crosses the windows and the output is not empty", async () => {
    const r = await load(studioClient(data).client, "shared", { period: "year_to_date" }, { sort: "spend", chip: "all", page: 1 });
    expect(r).toMatchObject({ ok: true });
    const view = (r as { view: Record<string, unknown> }).view;
    expect(JSON.stringify(view).length).toBeGreaterThan(2000);
    expect(JSON.stringify(view)).toContain("Client ");
  });
  it("reads the studio's appointments about once instead of about three times", async () => {
    const a = studioClient(data);
    const b = studioClient(data);
    await load(a.client, "separate", { period: "year_to_date" });
    await load(b.client, "shared", { period: "year_to_date" });
    expect(b.log.appointmentPages).toBe(2);
    expect(a.log.appointmentPages).toBeGreaterThan(b.log.appointmentPages * 2);
  });
});
vi.setConfig({ testTimeout: 60_000 });
describe("the Overview read: failure and cap semantics are unchanged", () => {
  const data = synthetic();
  it("a failed shared read falls back to the separate reads and the answer is the same as theirs", async () => {
    const separate = await load(studioClient(data).client, "separate");
    const fallback = await load(studioClient(data, 2).client, "shared");
    expect(fallback).toEqual(separate);
  });
  it("a read that fails stays UNAVAILABLE, never zero, with the shared reader in use", async () => {
    const failing = {
      from: (t: string) => (t === "appointments" ? table(t, data.appointments, { appointmentReads: 0, appointmentPages: 0 }, 1) : studioClient(data).client.from(t)),
    } as unknown as SupabaseClient;
    const r = await load(failing, "shared");
    expect(r).toMatchObject({ access: "granted", ok: true });
    const failingAgain = { from: (t: string) => (t === "appointments" ? table(t, data.appointments, { appointmentReads: 0, appointmentPages: 0 }, 1) : studioClient(data).client.from(t)) } as unknown as SupabaseClient;
    expect(r).toEqual(await load(failingAgain, "separate"));
  });
  it("more appointments than one read may return: the shared read gives up and the answer equals the separate reads' (capped sets unavailable)", async () => {
    const big = synthetic(10_100);
    const separate = await load(studioClient(big).client, "separate");
    const shared = await load(studioClient(big).client, "shared");
    expect(shared).toEqual(separate);
  });
  it.each([10_000, 10_100])("the counted first page at %i rows falls back immediately without scanning the whole studio", async (size) => {
    const big = synthetic(size);
    const sep = studioClient(big);
    const sepResult = await load(sep.client, "separate");
    const shared = studioClient(big);
    const sharedResult = await load(shared.client, "shared");
    expect(sharedResult).toEqual(sepResult);
    expect(shared.log.appointmentPages, "one counted page replaces the standalone count").toBe(sep.log.appointmentPages + 1);
  });
  it("a studio under the limit still uses the single read (the count does not turn it off)", async () => {
    const small = synthetic(1100);
    const a = studioClient(small);
    await load(a.client, "shared");
    expect(a.log.appointmentPages).toBe(2);
  });
  it("keeps identical rows with ties across page boundaries even at a lower server limit", async () => {
    const { readAppointmentsKeyset } = await import("@/lib/finance/statement-money-read");
    const rows = synthetic(2101);
    rows.appointments.shift();
    const baseline = studioClient(rows);
    const expected = await readAppointmentsKeyset(baseline.client, STUDIO, {});
    expect(expected.ok && expected.rows.length).toBe(2100);
    expect(baseline.log.appointmentPages).toBe(5);
    for (const serverLimit of [500, 750, 1000]) {
      const log = { appointmentReads: 0, appointmentPages: 0 };
      const client = {
        from: (t: string) => table(t, rows.appointments, log, undefined, serverLimit),
      } as unknown as SupabaseClient;
      expect(await readAppointmentsKeyset(client, STUDIO, {}, { pageSize: 1000 })).toEqual(expected);
      expect(log.appointmentPages).toBe(serverLimit === 500 ? 5 : serverLimit === 750 ? 4 : 3);
    }
  });
  it.each([9999, 10000, 10001])("honours the original read cap with wide pages at %i rows", async (size) => {
    const { readAppointmentsKeyset } = await import("@/lib/finance/statement-money-read");
    const db = studioClient(synthetic(size));
    const result = await readAppointmentsKeyset(db.client, STUDIO, {}, { pageSize: 1000 });
    if (size < 10000) expect(result.ok && result.rows.length).toBe(size);
    else expect(result).toEqual({ ok: false, reason: "too_many_appointments" });
    expect(db.log.appointmentPages).toBeLessThanOrEqual(11);
  });
  it("a start time with sub-millisecond digits is not cut in memory: it falls back and still equals the separate reads", async () => {
    const odd = synthetic(40);
    odd.appointments[10] = { ...odd.appointments[10], starts_at: "2026-11-03T15:00:00.123456+00:00" };
    const separate = await load(studioClient(odd).client, "separate");
    const shared = await load(studioClient(odd).client, "shared");
    expect(shared).toEqual(separate);
  });
});
