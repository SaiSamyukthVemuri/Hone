import { describe, expect, it } from "vitest";
import {
  buildProbeLotOptions,
  type ProbeLotInventoryRow,
} from "@/lib/record-keeping/probe-lot-inventory";
import {
  probeReselectDraftPatch,
  probeReselectMessage,
  reselectOpensNewEntry,
  resolveProbeReselect,
} from "@/lib/record-keeping/probe-reselect";
import type { ProbeLotSuggestion } from "@/lib/record-keeping/probe-lot-suggestion";

const TODAY = "2026-12-17";
const F3 = "sterex-gold-two-piece-f3-short";
const F2 = "sterex-stainless-steel-two-piece-f2-short";

function row(id: string, over: Partial<ProbeLotInventoryRow> = {}): ProbeLotInventoryRow {
  return {
    id,
    probeKey: F3,
    lotNumber: `LOT-${id}`,
    itemDescription: "Synthetic probe box",
    manufacturerName: null,
    expiryDate: "2027-06-01",
    dateDiscarded: null,
    ...over,
  };
}

const inventory = buildProbeLotOptions(
  [
    row("current-a"),
    row("current-b", { expiryDate: "2027-09-01" }),
    row("expired", { expiryDate: "2026-11-30" }),
    row("discarded", { dateDiscarded: "2026-12-01" }),
    row("other-probe", { probeKey: F2 }),
  ],
  TODAY,
);

function suggestion(over: Partial<ProbeLotSuggestion> = {}): ProbeLotSuggestion {
  return {
    lot: "",
    confirmed: true,
    inventoryItemId: null,
    lastConfirmedInventoryItemId: null,
    lastCharted: "",
    lastChartedInventoryItemId: null,
    lastChartedLifecycle: null,
    ...over,
  };
}

describe("resolveProbeReselect: the same eligible lot", () => {
  it("keeps the selected lot when it is current stock for this probe", () => {
    const r = resolveProbeReselect({
      probeKey: F3,
      inventoryItemId: "current-a",
      lotNumber: "LOT-current-a",
      inventory,
      suggestion: null,
    });
    expect(r).toEqual({ kind: "same-lot", option: inventory.find((o) => o.id === "current-a") });
  });

  it("fills the last confirmed lot for a probe with no lot yet (a copied area)", () => {
    const r = resolveProbeReselect({
      probeKey: F3,
      inventoryItemId: null,
      lotNumber: "",
      inventory,
      suggestion: suggestion({ lastConfirmedInventoryItemId: "current-b" }),
    });
    expect(r.kind).toBe("same-lot");
    expect(r.kind === "same-lot" && r.option.id).toBe("current-b");
  });

  it("works again on its own output (repeatable in one session)", () => {
    const first = resolveProbeReselect({ probeKey: F3, inventoryItemId: "current-a", lotNumber: "LOT-current-a", inventory, suggestion: null });
    const patch = probeReselectDraftPatch(first);
    const second = resolveProbeReselect({ probeKey: F3, inventoryItemId: patch.probeInventoryItemId, lotNumber: patch.probeLotNumber, inventory, suggestion: null });
    expect(second).toEqual(first);
  });
});

describe("resolveProbeReselect: an ineligible lot is never selected silently", () => {
  it("explains an expired lot and offers the other current lots", () => {
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: "expired", lotNumber: "LOT-expired", inventory, suggestion: null });
    expect(r.kind).toBe("ineligible");
    if (r.kind !== "ineligible") return;
    expect(r.reason).toBe("expired");
    expect(r.since).toBe("2026-11-30");
    expect(r.lotNumber).toBe("LOT-expired");
    expect(r.alternatives.map((o) => o.id).sort()).toEqual(["current-a", "current-b"]);
  });

  it("explains a discarded lot", () => {
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: "discarded", lotNumber: "LOT-discarded", inventory, suggestion: null });
    expect(r.kind === "ineligible" && r.reason).toBe("discarded");
    expect(r.kind === "ineligible" && r.since).toBe("2026-12-01");
  });

  it("treats a lot no longer in this probe's inventory as ineligible", () => {
    for (const id of ["gone", "other-probe"]) {
      const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: id, lotNumber: "LOT-x", inventory, suggestion: null });
      expect(r.kind === "ineligible" && r.reason).toBe("not-in-inventory");
    }
  });

  it("refuses a last confirmed lot that has since expired", () => {
    const r = resolveProbeReselect({
      probeKey: F3,
      inventoryItemId: null,
      lotNumber: "",
      inventory,
      suggestion: suggestion({ lastConfirmedInventoryItemId: "expired" }),
    });
    expect(r.kind === "ineligible" && r.reason).toBe("expired");
  });

  it("refuses a typed lot that matches a non-current inventory lot", () => {
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: null, lotNumber: " lot-discarded ", inventory, suggestion: null });
    expect(r.kind === "ineligible" && r.reason).toBe("discarded");
  });

  it("clears the lot from the draft so nothing ineligible is saved", () => {
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: "expired", lotNumber: "LOT-expired", inventory, suggestion: null });
    expect(probeReselectDraftPatch(r)).toEqual({ probeInventoryItemId: null, probeLotNumber: "", probeLotConfirmed: false });
  });

  it("says why, and that there is no other lot when none is current", () => {
    const onlyExpired = buildProbeLotOptions([row("expired", { expiryDate: "2026-11-30" })], TODAY);
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: "expired", lotNumber: "LOT-expired", inventory: onlyExpired, suggestion: null });
    expect(r.kind === "ineligible" && r.alternatives).toEqual([]);
    const msg = probeReselectMessage(r);
    expect(msg).toContain("LOT-expired expired on 2026-11-30");
    expect(msg).toContain("No other current lot");
  });
});

describe("resolveProbeReselect: other cases", () => {
  it("keeps a typed lot that is not in inventory, unconfirmed", () => {
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: null, lotNumber: "HANDWRITTEN-9", inventory, suggestion: null });
    expect(r).toEqual({ kind: "manual", lotNumber: "HANDWRITTEN-9" });
    expect(probeReselectDraftPatch(r)).toEqual({ probeInventoryItemId: null, probeLotNumber: "HANDWRITTEN-9", probeLotConfirmed: false });
  });

  it("asks to choose when there is no lot to repeat", () => {
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: null, lotNumber: "", inventory, suggestion: null });
    expect(r.kind).toBe("choose");
    expect(r.kind === "choose" && r.alternatives.map((o) => o.id).sort()).toEqual(["current-a", "current-b"]);
  });
});

describe("probeReselectDraftPatch and copy", () => {
  it("fills the same eligible lot, confirmed, in one step", () => {
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: "current-a", lotNumber: "LOT-current-a", inventory, suggestion: null });
    expect(probeReselectDraftPatch(r)).toEqual({ probeInventoryItemId: "current-a", probeLotNumber: "LOT-current-a", probeLotConfirmed: true });
  });

  it("names a new probe, never a reused one", () => {
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: "current-a", lotNumber: "LOT-current-a", inventory, suggestion: null });
    const msg = probeReselectMessage(r);
    expect(msg).toBe("New probe from the same lot, LOT-current-a.");
    expect(msg.toLowerCase()).not.toMatch(/reuse|same probe|again/);
  });
});

describe("reselectOpensNewEntry: past entries are left alone", () => {
  it("opens a new entry from a saved area that already records this probe and a lot", () => {
    expect(reselectOpensNewEntry({ isEdit: true, savedProbeKey: F3, savedLotNumber: "LOT-1", draftProbeKey: F3 })).toBe(true);
  });

  it("fills in place on a new area, on a saved area with no lot, or after the probe was changed", () => {
    expect(reselectOpensNewEntry({ isEdit: false, savedProbeKey: null, savedLotNumber: null, draftProbeKey: F3 })).toBe(false);
    expect(reselectOpensNewEntry({ isEdit: true, savedProbeKey: F3, savedLotNumber: " ", draftProbeKey: F3 })).toBe(false);
    expect(reselectOpensNewEntry({ isEdit: true, savedProbeKey: F2, savedLotNumber: "LOT-1", draftProbeKey: F3 })).toBe(false);
  });
});
