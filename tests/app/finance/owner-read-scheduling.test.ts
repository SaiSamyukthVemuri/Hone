import { afterEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CA, STUDIO, syntheticMonth, fakeSupabase } from "../../lib/finance/fixtures/synthetic-month";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: owner, studio }),
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async (id: string) => {
    expect(id).toBe(STUDIO);
    await new Promise(resolve => setTimeout(resolve, latency));
    return { ok: true, jurisdiction: { currency: "cad" } };
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => delayedClient() }));
import AnalyticsOverviewPage from "@/app/(app)/financials/analytics/page";
import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { loadStatementView } from "@/lib/finance/statement-read";

const owner = { role: "owner" };
const studio = { id: STUDIO, timezone: CA.timezone };
const rows = syntheticMonth(CA);
const db = fakeSupabase(() => rows) as SupabaseClient;
const latency = 20;
type Query = { then: (ok: (value: unknown) => void, fail: (error: unknown) => void) => void };

function delayedClient() {
  return {
    from(table: string) {
      const query = db.from(table) as unknown as Query;
      const run = query.then;
      query.then = (ok, fail) => setTimeout(() => run(ok, fail), latency);
      return query;
    },
  } as unknown as SupabaseClient;
}

afterEach(() => { vi.useRealTimers(); });

it("overlaps studio statement labels and ledger reads without changing the statement", async () => {
  const expected = await loadStatementView(owner, studio, "2026-11", "cad", db);
  expect(expected).toMatchObject({ access: "granted", ok: true });
  vi.useFakeTimers();
  const start = Date.now();
  const pending = loadStatementView(owner, studio, "2026-11", "cad", delayedClient());
  await vi.runAllTimersAsync();
  expect(await pending).toEqual(expected);
  expect(Date.now() - start).toBeLessThanOrEqual(3 * latency);
});

it.each([{}, { period: "year_to_date" }])("loads analytics appointments and currency together for %j and preserves all figures", async (raw) => {
  const now = new Date("2026-11-25T16:00:00Z");
  const expected = await loadOverview(owner, studio, "cad", raw, { strict: false }, now, db);
  if (expected.access !== "granted" || !expected.ok) throw new Error("Expected a populated overview");
  vi.useFakeTimers({ now });
  const pending = AnalyticsOverviewPage({ searchParams: Promise.resolve(raw) });
  await vi.runAllTimersAsync();
  expect((await pending)?.props.view).toEqual(expected.view);
  expect(Date.now() - now.getTime()).toBeLessThanOrEqual(3 * latency);
});

it("never runs the jurisdiction loader for a non-owner", async () => {
  const jurisdiction = vi.fn(async () => ({ ok: false, reason: "missing" } as const));
  const blocked = await loadOverview({ role: "assistant" }, studio, jurisdiction, {}, { strict: false }, new Date(), db);
  expect(blocked).toEqual({ access: "refused" });
  expect(jurisdiction).not.toHaveBeenCalled();
});

it("retains non-financial figures and omits all ledger requests if the currency is unknown", async () => {
  const now = new Date("2026-11-25T16:00:00Z");
  const opts = { strict: false, clients: { sort: "spend", chip: "all", page: 1 } } as const;
  const from = vi.fn((table: string) => db.from(table));
  const missing = async () => ({ ok: false, reason: "missing" } as const);
  const result = await loadOverview(owner, studio, missing, {}, opts, now, { from } as unknown as SupabaseClient);
  expect(result).toEqual(await loadOverview(owner, studio, null, {}, opts, now, db));
  expect(result).toMatchObject({ ok: true, view: {
    completedVisits: { available: true },
    collected: { available: false, reason: "currency_unknown" },
    clientsTable: { available: true },
  } });
  expect([...new Set(from.mock.calls.map(([table]) => table))].sort()).toEqual(["appointments", "clients", "practitioners"]);
});

it("reports a ledger failure even if the concurrent label read also throws", async () => {
  const client = {
    from(table: string) {
      if (table === "services") throw new Error("label lookup unavailable");
      const query = db.from(table) as unknown as Query;
      if (table === "sessions") query.then = ok => ok({ data: null, error: { message: "read failed" } });
      return query;
    },
  } as unknown as SupabaseClient;
  expect(await loadStatementView(owner, studio, "2026-11", "cad", client))
    .toEqual({ access: "granted", ok: false, reason: "read_failed" });
});
