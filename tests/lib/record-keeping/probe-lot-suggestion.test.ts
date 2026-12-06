import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  normalizeProbeLabel,
  resolveProbeLotSuggestion,
  type ProbeLotSuggestions,
} from "@/lib/record-keeping/probe-lot-suggestion";
import { PROBE_OPTIONS } from "@/lib/probes";

const probe = PROBE_OPTIONS[0];

function suggestions(over: Partial<ProbeLotSuggestions> = {}): ProbeLotSuggestions {
  return { byKey: {}, byLabel: {}, ...over };
}

describe("normalizeProbeLabel", () => {
  it("trims, lowercases, and collapses whitespace", () => {
    expect(normalizeProbeLabel("  Sterex ·  Gold ·  F2  Short ")).toBe(
      "sterex · gold · f2 short",
    );
    expect(normalizeProbeLabel(null)).toBe("");
    expect(normalizeProbeLabel(undefined)).toBe("");
  });
});

describe("resolveProbeLotSuggestion", () => {
  it("keyed match wins", () => {
    const s = suggestions({ byKey: { [probe.key]: { lot: "KEYLOT", confirmed: true, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "", lastChartedInventoryItemId: null, lastChartedLifecycle: null } } });
    expect(resolveProbeLotSuggestion(probe.key, s)).toEqual({ lot: "KEYLOT", confirmed: true, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "", lastChartedInventoryItemId: null, lastChartedLifecycle: null });
  });

  it("keyed match BEATS a label fallback", () => {
    const s = suggestions({
      byKey: { [probe.key]: { lot: "KEYLOT", confirmed: false, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "", lastChartedInventoryItemId: null, lastChartedLifecycle: null } },
      byLabel: { [normalizeProbeLabel(probe.displayLabel)]: { lot: "LABELLOT", confirmed: true, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "", lastChartedInventoryItemId: null, lastChartedLifecycle: null } },
    });
    expect(resolveProbeLotSuggestion(probe.key, s)?.lot).toBe("KEYLOT");
  });

  it("falls back to the normalized-label match when there is no keyed match", () => {
    const s = suggestions({
      byLabel: { [normalizeProbeLabel(probe.displayLabel)]: { lot: "LABELLOT", confirmed: false, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "", lastChartedInventoryItemId: null, lastChartedLifecycle: null } },
    });
    expect(resolveProbeLotSuggestion(probe.key, s)).toEqual({ lot: "LABELLOT", confirmed: false, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "", lastChartedInventoryItemId: null, lastChartedLifecycle: null });
  });

  it("returns null for an empty probe key or when nothing matches", () => {
    expect(resolveProbeLotSuggestion("", suggestions({ byKey: { x: { lot: "L", confirmed: true, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "", lastChartedInventoryItemId: null, lastChartedLifecycle: null } } }))).toBeNull();
    expect(resolveProbeLotSuggestion(probe.key, suggestions())).toBeNull();
  });

  it("preserves the confirmed flag through both paths (drives the helper copy)", () => {
    expect(
      resolveProbeLotSuggestion(probe.key, suggestions({ byKey: { [probe.key]: { lot: "L", confirmed: true, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "", lastChartedInventoryItemId: null, lastChartedLifecycle: null } } }))?.confirmed,
    ).toBe(true);
    expect(
      resolveProbeLotSuggestion(
        probe.key,
        suggestions({ byLabel: { [normalizeProbeLabel(probe.displayLabel)]: { lot: "L", confirmed: false, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "", lastChartedInventoryItemId: null, lastChartedLifecycle: null } } }),
      )?.confirmed,
    ).toBe(false);
  });
});

function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}

describe("form wiring (source pins — NOT a DOM behavior test)", () => {
  const FORM = read("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx");

  it("auto-fill goes through the ONE composed resolver, scoped PER PROBE, never auto-confirms", () => {
    expect(FORM).toMatch(/resolveProbeLotAutofill\(\{/);
    expect(FORM).toMatch(/probeKey: draft\.probeKey,/);
    expect(FORM).toMatch(/inventory: probeLotInventory,/);
    expect(FORM).toMatch(/suggestions: probeLotSuggestions,/);
    expect(FORM).not.toMatch(/resolveInventoryAutofill\(/);
    expect(FORM).toMatch(/if \(draft\.probeKey === lotOwnerProbeKey\) return;/);
    expect(FORM).not.toMatch(/lotEditedManually/);
    expect(FORM).toMatch(/const patch = probeLotDraftPatch\(result\);/);
    const AUTOFILL = read("lib/record-keeping/probe-lot-autofill.ts");
    expect(AUTOFILL).toMatch(/probeLotConfirmed: false;/);
    expect(AUTOFILL).not.toMatch(/probeLotConfirmed: true/);
  });

  it("typed values are protected (a manual edit binds to the CURRENT probe and clears the link)", () => {
    expect(FORM).toMatch(/setLotOwnerProbeKey\(draft\.probeKey\);/);
    expect(FORM).toMatch(/probeInventoryItemId: null,\s*\n\s*probeLotNumber: value,/);
  });

  it("shows truthful provenance copy for every resolved source", () => {
    const AUTOFILL = read("lib/record-keeping/probe-lot-autofill.ts");
    expect(AUTOFILL).toMatch(/Auto-filled from your last confirmed inventory lot/);
    expect(AUTOFILL).toMatch(/Only active inventory lot for this probe/);
    expect(AUTOFILL).toMatch(/Choose the lot\/batch from inventory/);
    expect(AUTOFILL).toMatch(/Auto-filled from your last charted lot for this probe, not linked to inventory/);
    expect(FORM).toMatch(/probeLotSourceMessage\(lotStatus\)/);
  });
});

describe("confirm control persists probe_lot_confirmed (source pins)", () => {
  const ACTIONS = read("app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts");
  it("create + update actions persist probe_lot_confirmed (only when a lot is present)", () => {
    const matches = ACTIONS.match(
      /probe_lot_confirmed:\s*\n?\s*Boolean\(input\.probeLotConfirmed\) &&\s*\n?\s*\(inv\.probeLotNumber \?\? ""\)\.trim\(\) !== ""/g,
    );
    expect(matches?.length).toBeGreaterThanOrEqual(2);
  });
  it("copyPreviousSessionAreasAction is contained: it copies no probe_key or lot (zero writes)", () => {
    const copyBlock = ACTIONS.slice(
      ACTIONS.indexOf("copyPreviousSessionAreasAction"),
      ACTIONS.indexOf("softDeleteSessionBlockAction"),
    );
    expect(copyBlock).toMatch(/temporarily unavailable/);
    expect(copyBlock).not.toMatch(/probe_key:/);
    expect(copyBlock).not.toMatch(/probe_lot_number/);
    expect(copyBlock).not.toMatch(/probe_lot_confirmed/);
    expect(copyBlock).not.toMatch(/probe_inventory_item_id/);
  });
});

describe("0155 hardening: no bypass of the validated resolver; frozen snapshot", () => {
  const ACTIONS = read("app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts");
  const FORM = read("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx");

  it("updateSessionBlockAction allowlists its patch columns — the inventory link / snapshot / confirmation can NOT be mass-assigned", () => {
    const setStart = ACTIONS.indexOf("PATCHABLE_BLOCK_COLUMNS = new Set");
    expect(setStart).toBeGreaterThan(-1);
    const allowlist = ACTIONS.slice(setStart, ACTIONS.indexOf("]);", setStart));
    expect(allowlist).not.toMatch(/probe_inventory_item_id/);
    expect(allowlist).not.toMatch(/probe_lot_number/);
    expect(allowlist).not.toMatch(/probe_lot_confirmed/);
    expect(ACTIONS).toMatch(/for \(const \[k, v\] of Object\.entries\(input\.patch\)\)/);
    expect(ACTIONS).toMatch(/if \(PATCHABLE_BLOCK_COLUMNS\.has\(k\)\)/);
  });

  it("the EDIT action reads the STORED probe + link + snapshot server-side and passes all three to the resolver (frozen snapshot; reclassification-safe)", () => {
    expect(ACTIONS).toMatch(
      /\.select\("probe_key, probe_inventory_item_id, probe_lot_number"\)/,
    );
    expect(ACTIONS).toMatch(/existingProbeKey: \(storedBlock\?\.probe_key/);
    expect(ACTIONS).toMatch(/existingInventoryItemId:\s*\n?\s*\(storedBlock\?\.probe_inventory_item_id/);
    expect(ACTIONS).toMatch(/existingSnapshot: \(storedBlock\?\.probe_lot_number/);
  });

  it("INVENTORY choice is still driven ONLY by lastConfirmedInventoryItemId, never the display winner's id", () => {
    const AUTOFILL = read("lib/record-keeping/probe-lot-autofill.ts");
    expect(AUTOFILL).toMatch(
      /suggestion\?\.lastConfirmedInventoryItemId\s*\?\?\s*null,/,
    );
    expect(AUTOFILL).not.toMatch(/suggestion\?\.inventoryItemId/);
    expect(FORM).not.toMatch(/lastSuggestion\?\.confirmed \? \(lastSuggestion\.inventoryItemId/);
  });
});
