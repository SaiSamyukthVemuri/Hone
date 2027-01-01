import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";
const PROBE = "sterex-gold-two-piece-f3-short";
const state = vi.hoisted(() => ({ expiry: "" }));
vi.mock("server-only", () => ({}));
const rows = (table: string): Record<string, unknown>[] =>
  table === "session_blocks"
    ? [{ probe_key: PROBE, probe_label: null, probe_lot_number: "LOT", probe_lot_confirmed: true, probe_inventory_item_id: ITEM, created_at: "2026-01-01T00:00:00Z" }]
    : [{ id: ITEM, studio_id: STUDIO, probe_key: PROBE, lot_number: "LOT", item_description: "Probes", manufacturer_name: null, expiry_date: state.expiry, date_discarded: null, used_up_on: null }];
const client = {
  from: (table: string) => {
    const query: unknown = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows(table), error: null }).then(resolve);
        if (prop === "maybeSingle") return async () => ({ data: rows(table)[0], error: null });
        return () => query;
      },
    });
    return query;
  },
} as unknown as SupabaseClient;
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client }));
const { getProbeLotInventory, getProbeLotSuggestions } = await import("@/lib/record-keeping/queries");
const { resolveProbeInventorySelection } = await import("@/lib/record-keeping/probe-inventory-validation");
const { todayInTz } = await import("@/lib/booking/tz");
const { supplyExpiryState } = await import("@/lib/record-keeping/expiry");

// Each pair is the last second of the expiry day at the studio, then the first second of the next day.
const MIDNIGHTS = [
  ["an ordinary midnight, studio behind the server", "America/Toronto", "2026-06-10", "2026-06-11T03:59:59Z", "2026-06-11T04:00:00Z"],
  ["the day the clocks go forward", "America/Toronto", "2026-03-08", "2026-03-09T03:59:59Z", "2026-03-09T04:00:00Z"],
  ["the day the clocks go back", "America/Toronto", "2026-11-01", "2026-11-02T04:59:59Z", "2026-11-02T05:00:00Z"],
  ["the new year", "America/Toronto", "2026-12-31", "2027-01-01T04:59:59Z", "2027-01-01T05:00:00Z"],
  ["a studio ahead of the server", "Australia/Sydney", "2026-06-10", "2026-06-10T13:59:59Z", "2026-06-10T14:00:00Z"],
  ["the new year, studio ahead of the server", "Pacific/Auckland", "2026-12-31", "2026-12-31T10:59:59Z", "2026-12-31T11:00:00Z"],
] as const;

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

describe.each(MIDNIGHTS)("%s", (_name, timezone, expiry, lastSecond, nextDay) => {
  it.each([[lastSecond, false], [nextDay, true]] as const)("at %s the lot is expired: %s", async (now, expired) => {
    vi.setSystemTime(new Date(now));
    state.expiry = expiry;
    expect((await getProbeLotInventory(STUDIO, timezone))[0].isExpired, "the lot picker").toBe(expired);
    expect((await getProbeLotSuggestions(STUDIO, timezone)).byKey[PROBE].lastChartedLifecycle, "the last charted lot").toBe(expired ? "not-current" : "current");
    const saved = await resolveProbeInventorySelection(client, { id: STUDIO, timezone }, { probeInventoryItemId: ITEM, probeKey: PROBE, manualLotNumber: null, probeLotConfirmed: false });
    expect(saved.ok, "saving the chart without a confirmation").toBe(!expired);
    expect(supplyExpiryState(expiry, todayInTz(timezone)), "the register and the reminder").toBe(expired ? "expired" : "today");
  });
});
