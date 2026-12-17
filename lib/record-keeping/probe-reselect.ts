import {
  activeProbeLotOptionsForProbe,
  isCurrentStock,
  probeLotOptionsForProbe,
  type ProbeLotOption,
} from "@/lib/record-keeping/probe-lot-inventory";
import type { ProbeLotSuggestion } from "@/lib/record-keeping/probe-lot-suggestion";

export type ProbeReselectIneligibleReason = "expired" | "discarded" | "used-up" | "not-in-inventory";

export type ProbeReselect =
  | { kind: "same-lot"; option: ProbeLotOption }
  | {
      kind: "ineligible";
      reason: ProbeReselectIneligibleReason;
      lotNumber: string;
      since: string | null;
      alternatives: ProbeLotOption[];
    }
  | { kind: "manual"; lotNumber: string }
  | { kind: "choose"; alternatives: ProbeLotOption[] };

function ineligible(
  option: ProbeLotOption,
  alternatives: ProbeLotOption[],
): Extract<ProbeReselect, { kind: "ineligible" }> {
  if (option.isDiscarded) {
    return { kind: "ineligible", reason: "discarded", lotNumber: option.lotNumber, since: option.dateDiscarded, alternatives };
  }
  if (option.isUsedUp) {
    return { kind: "ineligible", reason: "used-up", lotNumber: option.lotNumber, since: option.usedUpOn, alternatives };
  }
  return { kind: "ineligible", reason: "expired", lotNumber: option.lotNumber, since: option.expiryDate, alternatives };
}

export function resolveProbeReselect(args: {
  probeKey: string;
  inventoryItemId: string | null;
  lotNumber: string;
  inventory: ReadonlyArray<ProbeLotOption>;
  suggestion: ProbeLotSuggestion | null;
}): ProbeReselect {
  const key = args.probeKey.trim();
  const forProbe = probeLotOptionsForProbe(args.inventory, key);
  const active = activeProbeLotOptionsForProbe(args.inventory, key);
  const lot = args.lotNumber.trim();
  const others = (id: string | null) => active.filter((o) => o.id !== id);

  const linkedId =
    (args.inventoryItemId ?? "").trim() ||
    (lot ? "" : (args.suggestion?.lastConfirmedInventoryItemId ?? "").trim());

  if (linkedId) {
    const option = forProbe.find((o) => o.id === linkedId);
    if (!option) {
      return { kind: "ineligible", reason: "not-in-inventory", lotNumber: lot, since: null, alternatives: others(null) };
    }
    return isCurrentStock(option) ? { kind: "same-lot", option } : ineligible(option, others(option.id));
  }

  if (lot) {
    const wanted = lot.toLowerCase();
    const stale = forProbe.find((o) => !isCurrentStock(o) && o.lotNumber.trim().toLowerCase() === wanted);
    return stale ? ineligible(stale, others(stale.id)) : { kind: "manual", lotNumber: lot };
  }

  return { kind: "choose", alternatives: active };
}

export type ProbeReselectDraftPatch = {
  probeInventoryItemId: string | null;
  probeLotNumber: string;
  probeLotConfirmed: boolean;
};

export function probeReselectDraftPatch(result: ProbeReselect): ProbeReselectDraftPatch {
  switch (result.kind) {
    case "same-lot":
      return { probeInventoryItemId: result.option.id, probeLotNumber: result.option.lotNumber, probeLotConfirmed: true };
    case "manual":
      return { probeInventoryItemId: null, probeLotNumber: result.lotNumber, probeLotConfirmed: false };
    default:
      return { probeInventoryItemId: null, probeLotNumber: "", probeLotConfirmed: false };
  }
}

function reasonText(r: Extract<ProbeReselect, { kind: "ineligible" }>): string {
  const lot = r.lotNumber ? `Lot ${r.lotNumber}` : "That lot";
  if (r.reason === "expired") return `${lot} expired on ${r.since}`;
  if (r.reason === "discarded") return `${lot} was marked discarded on ${r.since}`;
  if (r.reason === "used-up") return `${lot} was marked used up on ${r.since}`;
  return `${lot} is no longer in your inventory for this probe`;
}

export function probeReselectMessage(result: ProbeReselect): string {
  switch (result.kind) {
    case "same-lot":
      return `New probe from the same lot, ${result.option.lotNumber}.`;
    case "manual":
      return `New probe. Lot ${result.lotNumber} is not linked to inventory: check the package.`;
    case "choose":
      return result.alternatives.length > 0
        ? "New probe. Choose its lot."
        : "New probe. No current lot for this probe: enter the lot or add it to inventory.";
    case "ineligible":
      return `${reasonText(result)}, so it was not selected. ${
        result.alternatives.length > 0
          ? "Choose another lot."
          : "No other current lot for this probe: enter the lot or add it to inventory."
      }`;
  }
}

export function reselectOpensNewEntry(args: {
  isEdit: boolean;
  savedProbeKey: string | null | undefined;
  savedLotNumber: string | null | undefined;
  draftProbeKey: string;
}): boolean {
  const savedKey = (args.savedProbeKey ?? "").trim();
  return (
    args.isEdit &&
    savedKey !== "" &&
    savedKey === args.draftProbeKey.trim() &&
    (args.savedLotNumber ?? "").trim() !== ""
  );
}
