import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/finance/statement-money-read", async (orig) => {
  const real = await orig<typeof import("@/lib/finance/statement-money-read")>();
  return { ...real, readMoneyForAppointments: vi.fn(real.readMoneyForAppointments) };
});

// HON-109: the Clients tab's lifetime column is shown only for clients with a visit in the chosen period, so the earlier visits' money is read for THEIR earlier
// visits only (it used to be read for every earlier visit of every client, most of the tab's wait). Two things are pinned here:
//  1. the whole Clients-tab output is byte-identical to what the loader gave BEFORE the change (golden digests, recorded on the base commit with RECORD_GOLDEN=1);
//  2. the money read really is narrower: every id it is asked about belongs to a client of the period, and it is asked about fewer visits than the whole history.

import { NOW, studio, studioClient, synthetic } from "./helpers-synthetic-studio";

const GOLDEN = path.join(__dirname, "overview-lifetime-scope.golden.json");
type Sort = "spend" | "lifetime" | "visits" | "name";
const CASES: Array<[string, Record<string, string>, Sort, number]> = [
  ["month to date", {}, "spend", 1],
  ["month to date, by lifetime", {}, "lifetime", 1],
  ["month to date, page 2 by name", {}, "name", 2],
  ["previous month", { period: "previous_month" }, "lifetime", 1],
  ["year to date", { period: "year_to_date" }, "lifetime", 1],
  ["custom range", { period: "custom", from: "2026-06-01", to: "2026-07-31" }, "spend", 1],
  ["one practitioner", { practitioner: "pr-2" }, "lifetime", 1],
  ["a period with no visits", { period: "custom", from: "2026-01-01", to: "2026-01-31" }, "lifetime", 1],
];
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const run = async (client: SupabaseClient, raw: Record<string, string>, sort: Sort, page: number) => {
  const { loadOverview } = await import("@/lib/business-analytics/server/overview-read");
  return loadOverview({ role: "owner" }, studio, "cad", raw, { strict: false, clients: { sort, chip: "all", page } }, NOW, client);
};

describe("the Clients tab output is unchanged by reading the lifetime money for the period's clients only", () => {
  const data = synthetic();
  const golden: Record<string, string> = fs.existsSync(GOLDEN) ? JSON.parse(fs.readFileSync(GOLDEN, "utf8")) : {};
  const recorded: Record<string, string> = {};
  for (const [label, raw, sort, page] of CASES) {
    it(`${label}: the whole output equals the digest recorded before the change`, async () => {
      const r = await run(studioClient(data).client, raw, sort, page);
      expect(r).toMatchObject({ access: "granted", ok: true });
      const d = digest(r);
      if (process.env.RECORD_GOLDEN) { recorded[label] = d; fs.writeFileSync(GOLDEN, JSON.stringify({ ...golden, ...recorded }, null, 1) + "\n"); return; }
      expect(d).toBe(golden[label]);
    });
  }
  it("anti-vacuity: the lifetime column is populated for the busiest case", async () => {
    const r = await run(studioClient(data).client, { period: "year_to_date" }, "lifetime", 1);
    expect(JSON.stringify(r)).toMatch(/lifetimePaidCents":[1-9]/);
  });
});

describe("the lifetime money read asks only about the period's clients", () => {
  const data = synthetic();
  const clientOf = new Map(data.appointments.map((a) => [a.id as string, a.client_id as string]));
  const at = new Map(data.appointments.map((a) => [a.id as string, a.__t as number]));
  const NOV1 = Date.parse("2026-11-01T04:00:00Z"); // midnight, studio time, at the start of the month-to-date window
  const OCT1 = Date.parse("2026-10-01T04:00:00Z"); // the start of its comparison window
  it("month to date: it is asked about exactly the earlier visits of the clients who visited in the period, not about the whole history", async () => {
    const { readMoneyForAppointments } = await import("@/lib/finance/statement-money-read");
    const spy = vi.mocked(readMoneyForAppointments);
    spy.mockClear();
    const r = await run(studioClient(data).client, {}, "lifetime", 1);
    expect(r).toMatchObject({ ok: true });
    const calls = spy.mock.calls.map((c) => [...(c[2] as readonly string[])]);
    const current = calls.find((ids) => ids.some((id) => (at.get(id) as number) >= NOV1));
    const history = calls.find((ids) => ids.some((id) => (at.get(id) as number) < OCT1));
    expect(current?.length).toBeGreaterThan(0);
    expect(history?.length).toBeGreaterThan(0);
    const periodClients = new Set((current as string[]).map((id) => clientOf.get(id)));
    const everyEarlier = data.appointments.filter((a) => (a.__t as number) < NOV1).map((a) => a.id as string);
    const expected = everyEarlier.filter((id) => periodClients.has(clientOf.get(id)));
    expect([...(history as string[])].sort()).toEqual([...expected].sort());
    // anti-vacuity: the narrowing is real in this data (the period's clients are a minority of everyone with earlier visits)
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(everyEarlier.length / 2);
  });
});

vi.setConfig({ testTimeout: 60_000 });
