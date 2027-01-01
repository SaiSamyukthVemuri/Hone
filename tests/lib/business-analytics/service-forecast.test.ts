import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadServiceForecast } from "@/lib/business-analytics/server/service-forecast";

type Visit = {
  id: string;
  startsAt: string;
  status: string;
  clientId: string;
  serviceId: string | null;
  durationMinutes: number | null;
};

const db = vi.hoisted(() => ({
  visits: [] as Visit[],
  reads: [] as string[],
  services: [] as { id: string; studio_id: string; price_cents: number | null }[],
  serviceCount: 1,
  offset: 0,
  fail: false,
  window: { startUtc: "", endUtc: "" },
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      select: () => ({
        eq: (field: string, id: string) => {
          db.reads.push(table + "/" + field + "/" + id);
          return {
            gte: (_: string, start: string) => ({
              lt: (_: string, end: string) => ({
                count: db.visits.length + db.offset,
                error: start !== db.window.startUtc || end !== db.window.endUtc,
              }),
            }),
            limit: () => ({ data: db.services, error: false, count: db.serviceCount }),
          };
        },
      }),
    }),
  }),
}));
vi.mock("@/lib/finance/statement-money-read", () => ({
  readAppointmentsKeyset: async (_: unknown, id: string, window: typeof db.window) => {
    db.reads.push("visits/" + id);
    db.window = window;
    if (db.fail) throw new Error("forecast read failed");
    return { ok: true, rows: db.visits };
  },
}));

const studio = { id: "studio-a", timezone: "America/Toronto" };
const owner = { role: "owner", active: true, studio_id: studio.id };
const now = new Date("2026-03-09T03:30:00Z");
function sample(day: number, i = 1): Visit {
  return {
    id: "row-" + i + "-" + day, clientId: "person-" + i, serviceId: "hour",
    durationMinutes: 60, startsAt: new Date(Date.UTC(2026, 2, 8 + day, 16)).toISOString(),
    status: day > 0 ? "confirmed" : "completed",
  };
}
const history = () => Array.from({ length: 84 }, (_, i) => sample(i - 84));
const load = () => loadServiceForecast(owner, studio, now, "usd");
beforeEach(() => {
  db.visits = history();
  db.reads = [];
  db.services = [{ id: "hour", studio_id: studio.id, price_cents: 5001 }];
  db.serviceCount = 1;
  db.offset = 0;
  db.fail = false;
});

describe("owner service forecast", () => {
  it("makes no read for an inactive, non-owner or mismatched identity", async () => {
    for (const patch of [{ active: false }, { role: "practitioner" }, { studio_id: "studio-b" }]) {
      expect(await loadServiceForecast({ ...owner, ...patch }, studio, now, "usd")).toEqual({ ok: false });
    }
    expect(db.reads).toEqual([]);
  });

  it("scopes every read, uses local days over DST, and exports aggregate cents only", async () => {
    db.visits.push(sample(0), sample(1), sample(30), sample(31), sample(90));
    const r = await load();
    expect(db.reads.sort()).toEqual(["appointments/studio_id/studio-a", "services/studio_id/studio-a", "visits/studio-a"]);
    expect(db.window).toEqual({ startUtc: "2025-12-14T05:00:00.000Z", endUtc: "2026-06-07T04:00:00.000Z" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.forecast).toMatchObject({ issuedOn: "2026-03-08", currency: "usd", studioId: studio.id, prices: [["hour", 5001]] });
    expect(r.scenarios.map(s => s.booked.cents)).toEqual([10002, 20004]);
    expect(r.scenarios.map(s => s.value?.typical)).toEqual([150030, 450090]);
    expect(JSON.stringify(r)).not.toMatch(/row-|person-|clientId|startsAt/);
  });

  it("keeps a genuinely empty studio distinct from an incomplete read", async () => {
    db.visits = [];
    expect(await load()).toMatchObject({ ok: true, forecast: null, scenarios: [
      { booked: { minutes: 0, cents: 0 }, value: null }, { booked: { minutes: 0, cents: 0 }, value: null },
    ] });
    db.offset = 1;
    expect(await load()).toEqual({ ok: false });
  });

  it("counts a studio over 1,000 appointments and rejects a missing page", async () => {
    db.visits = Array.from({ length: 17 * 84 }, (_, i) => sample((i % 84) - 84, Math.floor(i / 84)));
    expect(db.visits).toHaveLength(1428);
    const full = await loadServiceForecast(owner, studio, now, "cad");
    expect(full).toMatchObject({ ok: true, forecast: { currency: "cad", issuedOn: "2026-03-08" } });
    if (full.ok) expect(full.scenarios[1].value?.typical).toBe(17 * 90 * 5001);
    db.offset = db.visits.length - 1000;
    db.visits = db.visits.slice(0, 1000);
    expect(await load()).toEqual({ ok: false });
  });

  it("withholds unpriced amounts without suppressing hours or substituting zero", async () => {
    db.visits.push(sample(2));
    db.services[0].price_cents = null;
    const r = await load();
    expect(r).toMatchObject({ ok: true, forecast: null });
    if (r.ok) expect(r.scenarios[0]).toMatchObject({ booked: { minutes: 60, cents: null }, minutes: { typical: 1800 }, value: null });
    db.services[0].price_cents = 0;
    expect(await load()).toMatchObject({ ok: true, forecast: { prices: [["hour", 0]] } });
  });

  it("refuses partial, ambiguous and interrupted data without persisting an estimate", async () => {
    db.serviceCount = 2;
    expect(await load()).toEqual({ ok: false });
    db.serviceCount = 1;
    db.services[0].studio_id = "studio-b";
    expect(await load()).toEqual({ ok: false });
    db.services[0].studio_id = studio.id;
    for (const invalid of [sample(-2), { ...sample(-2), id: "other" }, { ...sample(1), serviceId: null }, { ...sample(2), durationMinutes: null }, { ...sample(-3), id: "late", status: "confirmed" }]) {
      db.visits = [...history(), invalid];
      expect(await load()).toEqual({ ok: false });
    }
    db.visits = history();
    db.fail = true;
    expect(await load()).toEqual({ ok: false });
    db.fail = false;
    expect((await load()).ok).toBe(true);
  });
});
