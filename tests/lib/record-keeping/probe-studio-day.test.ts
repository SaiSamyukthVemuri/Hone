import { createClient } from "@supabase/supabase-js";
import { afterEach, expect, it, vi } from "vitest";
import { todayInTz } from "@/lib/booking/tz";
import { resolveProbeInventorySelection } from "@/lib/record-keeping/probe-inventory-validation";
import { getProbeLotInventory, getProbeLotSuggestions } from "@/lib/record-keeping/queries";

const lot = {
  id: "22222222-2222-2222-2222-222222222222",
  studio_id: "studio",
  lot_number: "SYN-LOT",
  probe_key: "sterex-gold-two-piece-f3-short",
  expiry_date: "2026-06-15",
  date_discarded: null,
  used_up_on: null,
};
const db = createClient("https://example.test", "synthetic", {
  global: {
    fetch: async (request, init) => {
      const url = new URL(request instanceof Request ? request.url : String(request));
      if (url.pathname.endsWith("/session_blocks")) {
        return Response.json([{
          probe_key: lot.probe_key,
          probe_lot_number: lot.lot_number,
          probe_inventory_item_id: lot.id,
          created_at: "2026-06-14T12:00:00Z",
        }]);
      }
      if (!url.pathname.endsWith("/record_keeping_sterile_items")) throw new Error("Unexpected query");
      const single = new Headers(init?.headers).get("accept")?.includes("object");
      return Response.json(single ? lot : [lot]);
    },
  },
});

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/supabase/queries", () => ({ getSessionBlockAreasByBlockIds: vi.fn() }));

afterEach(() => { vi.useRealTimers(); });

it.each([
  ["America/Toronto", "2026-06-16T03:59:59Z", true],
  ["America/Toronto", "2026-06-16T04:00:00Z", false],
  ["Asia/Tokyo", "2026-06-15T15:00:00Z", false],
] as const)("picker, suggested lot and unconfirmed save agree in %s at %s", async (studioTimezone, now, current) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
  const today = todayInTz(studioTimezone);
  const [inventory, suggestions, save] = await Promise.all([
    getProbeLotInventory(lot.studio_id, today),
    getProbeLotSuggestions(lot.studio_id, today),
    resolveProbeInventorySelection(db, lot.studio_id, {
      studioTimezone,
      probeKey: lot.probe_key,
      probeInventoryItemId: lot.id,
      probeLotConfirmed: false,
      manualLotNumber: null,
    }),
  ]);
  expect.soft(inventory[0].isExpired).toBe(!current);
  expect.soft(suggestions.byKey[lot.probe_key].lastChartedLifecycle).toBe(current ? "current" : "not-current");
  expect(save.ok ? save.probeInventoryItemId : save.error).toEqual(current ? lot.id : expect.stringMatching(/expired/));
});
