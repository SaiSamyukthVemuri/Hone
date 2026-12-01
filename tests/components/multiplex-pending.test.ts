import { describe, expect, it } from "vitest";
import { pendingMultiplexConversions } from "@/lib/machines/multiplex-convert";

const legacy = { id: "L", sort_order: 1, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null, probe_key: "p", probe_lot_number: "LOT", primary_area: "Chin", side: "left", structured_areas: [{ area: "Chin", laterality: "left" }] };
const twin = { ...legacy, id: "N", sort_order: 2, machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex" };

describe("HON-8: an interrupted switch is found again when the visit is reopened", () => {
  it("a live legacy area with a later MultiPlex twin is pending", () => {
    expect([...pendingMultiplexConversions([legacy, twin])]).toEqual([["L", "N"]]);
  });
  it("it never offers on a finished switch (the old area is retired and no longer in the list)", () => {
    expect(pendingMultiplexConversions([twin]).size).toBe(0);
  });
  it("a different body area, probe or lot is not a twin; an earlier MultiPlex area is not either", () => {
    expect(pendingMultiplexConversions([legacy, { ...twin, structured_areas: [{ area: "Lip", laterality: "left" }] }]).size).toBe(0);
    expect(pendingMultiplexConversions([legacy, { ...twin, probe_lot_number: "OTHER" }]).size).toBe(0);
    expect(pendingMultiplexConversions([legacy, { ...twin, sort_order: 0 }]).size).toBe(0);
  });
  it("a retired area is never pending, and a native area is never offered a switch", () => {
    expect(pendingMultiplexConversions([{ ...legacy, deleted_at: "x" }, twin]).size).toBe(0);
    expect(pendingMultiplexConversions([{ ...legacy, machine_profile_id: "x" }, twin]).size).toBe(0);
  });
});
