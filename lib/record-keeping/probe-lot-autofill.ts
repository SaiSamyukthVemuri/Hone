import {
  activeProbeLotOptionsForProbe,
  matchesNonCurrentProbeLot,
  resolveInventoryAutofill,
  type ProbeLotOption,
} from "@/lib/record-keeping/probe-lot-inventory";
import {
  resolveProbeLotSuggestion,
  type ProbeLotSuggestions,
} from "@/lib/record-keeping/probe-lot-suggestion";

export type ProbeLotAutofillResult =
  | { kind: "last-confirmed"; option: ProbeLotOption }
  | { kind: "only-active"; option: ProbeLotOption }
  // Ambiguous inventory: the practitioner picks. Nothing is filled.
  | { kind: "choose" }
  // History-backed: a lot NUMBER only, never a link, never confirmed.
  | { kind: "from-history"; lotNumber: string }
  // Nothing known.
  | { kind: "none" };

export function resolveProbeLotAutofill(args: {
  probeKey: string;
  inventory: ReadonlyArray<ProbeLotOption>;
  suggestions: ProbeLotSuggestions;
}): ProbeLotAutofillResult {
  const { probeKey, inventory, suggestions } = args;
  if (!probeKey.trim()) return { kind: "none" };

  const active = activeProbeLotOptionsForProbe(inventory, probeKey);

  if (active.length > 0) {
    const suggestion = resolveProbeLotSuggestion(probeKey, suggestions);
    const inv = resolveInventoryAutofill(
      inventory,
      probeKey,
      suggestion?.lastConfirmedInventoryItemId ?? null,
    );
    if (inv.kind === "choose") return { kind: "choose" };
    return inv;
  }

  const suggestion = resolveProbeLotSuggestion(probeKey, suggestions);
  const lot = (suggestion?.lastCharted ?? "").trim();
  if (lot) {
    // Constraint: never auto-fill an unusable lot as free text; that bypasses the linked-lot gate.
    if (matchesNonCurrentProbeLot(inventory, probeKey, lot)) return { kind: "choose" };

    const chartedId = (suggestion?.lastChartedInventoryItemId ?? "").trim();
    if (chartedId && suggestion?.lastChartedLifecycle !== "current") {
      return { kind: "choose" };
    }
    return { kind: "from-history", lotNumber: lot };
  }

  return { kind: "none" };
}

export type ProbeLotDraftPatch = {
  probeLotNumber: string;
  probeInventoryItemId: string | null;
  probeLotConfirmed: false;
};

export function probeLotDraftPatch(
  result: ProbeLotAutofillResult,
): ProbeLotDraftPatch {
  switch (result.kind) {
    case "last-confirmed":
    case "only-active":
      return {
        probeLotNumber: result.option.lotNumber,
        probeInventoryItemId: result.option.id,
        probeLotConfirmed: false,
      };
    case "from-history":
      return {
        probeLotNumber: result.lotNumber,
        probeInventoryItemId: null,
        probeLotConfirmed: false,
      };
    case "choose":
    case "none":
    default:
      return {
        probeLotNumber: "",
        probeInventoryItemId: null,
        probeLotConfirmed: false,
      };
  }
}

export function probeLotSourceMessage(
  kind: ProbeLotAutofillResult["kind"],
): string | null {
  switch (kind) {
    case "last-confirmed":
      return "Auto-filled from your last confirmed inventory lot. Confirm the package.";
    case "only-active":
      return "Only active inventory lot for this probe. Confirm the package.";
    case "choose":
      return "Choose the lot/batch from inventory.";
    case "from-history":
      return "Auto-filled from your last charted lot for this probe, not linked to inventory. Check the package.";
    case "none":
    default:
      return null;
  }
}
