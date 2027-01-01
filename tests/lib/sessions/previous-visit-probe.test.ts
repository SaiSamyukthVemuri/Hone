import { expect, it } from "vitest";
import { previousVisitProbe } from "@/lib/sessions/previous-visit-probe";
const key = "velona-insulated-one-piece-f4-na";
const block = { id: "area", probe_key: key, probe_lot_number: "V4", probe_lot_confirmed: true, probe_inventory_item_id: "stock" };
const item = { id: "stock", probeKey: key, lotNumber: "V4", isExpired: false, isDiscarded: false, usedUpOn: null, isUsedUp: false,
  itemDescription: "Synthetic F4", manufacturerName: "Velona", expiryDate: null, dateDiscarded: null };
it("offers the recorded lot with its actual provenance even when manual text matches stock", () => {
  expect(previousVisitProbe([block], [item])).toMatchObject({ key, lot: "V4", inventoryId: "stock" });
  expect(previousVisitProbe([{ ...block, probe_inventory_item_id: null }], [item])).toMatchObject({ key, lot: "V4", inventoryId: null });
});
it("omits unconfirmed, missing and legacy-only probes without falling back to an older block", () => {
  expect(previousVisitProbe([], [item])).toBeNull();
  for (const latest of [{ ...block, probe_lot_confirmed: false }, { ...block, probe_key: null, probe_label: "Legacy" },
    { ...block, probe_lot_number: null }]) {
    expect(previousVisitProbe([block, latest], [item])).toBeNull();
  }
});
it("requires the same current inventory row, catalog probe and package number", () => {
  expect(previousVisitProbe([block], [])).toBeNull();
  for (const change of [{ id: "replacement" }, { lotNumber: "corrected" }, { probeKey: "other" },
    { isExpired: true }, { isDiscarded: true }, { isUsedUp: true, usedUpOn: "2026-12-10" }]) {
    expect(previousVisitProbe([block], [{ ...item, ...change }])).toBeNull();
  }
});
it.each([{ isExpired: true }, { isDiscarded: true }, { isUsedUp: true, usedUpOn: "2026-12-10" }])("checks known stock before offering a manual lot (%o)", (state) => {
  const manual = { ...block, probe_inventory_item_id: null, probe_lot_number: " v4 " };
  const flagged = { ...item, ...state };
  expect(previousVisitProbe([manual], [item, flagged])).toBeNull();
  expect(previousVisitProbe([manual], [{ ...flagged, probeKey: "other" }])).toMatchObject({ lot: "v4", inventoryId: null });
});
