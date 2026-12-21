import { describe, expect, it } from "vitest";
import {
  buildProbeLotOptions,
  isCurrentStock,
  probeLotOptionLabel,
  type ProbeLotInventoryRow,
} from "@/lib/record-keeping/probe-lot-inventory";
import { probeReselectMessage, resolveProbeReselect } from "@/lib/record-keeping/probe-reselect";
import { chartedLifecycleStatus } from "@/lib/record-keeping/probe-lot-suggestion";
import { summarizeSupplyExpiry } from "@/lib/record-keeping/expiry";
import { resolveProbeLotAutofill } from "@/lib/record-keeping/probe-lot-autofill";

const TODAY = "2026-12-17";
const F3 = "sterex-gold-two-piece-f3-short";

function row(id: string, over: Partial<ProbeLotInventoryRow> = {}): ProbeLotInventoryRow {
  return {
    id,
    probeKey: F3,
    lotNumber: `SYN-${id}`,
    itemDescription: "Synthetic probe box",
    manufacturerName: null,
    expiryDate: "2027-06-01",
    dateDiscarded: null,
    usedUpOn: null,
    ...over,
  };
}

describe("HON-307: a used-up lot is not current stock", () => {
  const options = buildProbeLotOptions(
    [row("used", { usedUpOn: "2026-12-10" }), row("current")],
    TODAY,
  );
  const used = options.find((o) => o.id === "used")!;

  it("carries the used-up date and leaves current stock", () => {
    expect(used.isUsedUp).toBe(true);
    expect(used.usedUpOn).toBe("2026-12-10");
    expect(isCurrentStock(used)).toBe(false);
    expect(isCurrentStock(options.find((o) => o.id === "current")!)).toBe(true);
  });

  it("sorts after current stock and is labelled used up", () => {
    expect(options.map((o) => o.id)).toEqual(["current", "used"]);
    expect(probeLotOptionLabel(used)).toContain("USED UP 2026-12-10");
  });

  it("Reselect refuses it with Used up as the reason and offers the current lot", () => {
    const r = resolveProbeReselect({ probeKey: F3, inventoryItemId: "used", lotNumber: "SYN-used", inventory: options, suggestion: null });
    expect(r.kind === "ineligible" && r.reason).toBe("used-up");
    expect(r.kind === "ineligible" && r.alternatives.map((o) => o.id)).toEqual(["current"]);
    expect(probeReselectMessage(r)).toBe("Lot SYN-used was marked used up on 2026-12-10, so it was not selected. Choose another lot.");
  });

  it("is never auto-filled as the last confirmed lot", () => {
    const r = resolveProbeLotAutofill({
      probeKey: F3,
      inventory: buildProbeLotOptions([row("used", { usedUpOn: "2026-12-10" })], TODAY),
      suggestions: { byKey: { [F3]: { lot: "SYN-used", confirmed: true, inventoryItemId: "used", lastConfirmedInventoryItemId: "used", lastCharted: "SYN-used", lastChartedInventoryItemId: "used", lastChartedLifecycle: "not-current" } }, byLabel: {} },
    });
    expect(r.kind).toBe("choose");
  });

  it("charted history reads the lot as not current", () => {
    expect(chartedLifecycleStatus({ expiryDate: "2027-01-01", dateDiscarded: null, usedUpOn: "2026-12-10" }, TODAY)).toBe("not-current");
  });

  it("raises no expiry warning", () => {
    expect(summarizeSupplyExpiry([{ expiry_date: "2026-12-01", date_discarded: null, used_up_on: "2026-12-10" }], TODAY)).toEqual({ expired: 0, expiring: 0 });
  });

  it("an unset used-up date keeps old rows current (no backfill)", () => {
    const legacy = buildProbeLotOptions([{ ...row("legacy"), usedUpOn: undefined }], TODAY)[0];
    expect(legacy.isUsedUp).toBe(false);
    expect(isCurrentStock(legacy)).toBe(true);
  });
});
