import { findProbeOptionByKey } from "@/lib/probes";

export type ProbeLotSuggestion = {
  lot: string;
  confirmed: boolean;
  inventoryItemId: string | null;
  lastConfirmedInventoryItemId: string | null;
  lastCharted: string;
  lastChartedInventoryItemId: string | null;
  lastChartedLifecycle: ChartedLifecycleStatus | null;
};

export type ChartedLifecycleStatus = "current" | "not-current" | "unknown";

export function chartedLifecycleStatus(
  fact:
    | { expiryDate: string | null; dateDiscarded: string | null; usedUpOn?: string | null }
    | null
    | undefined,
  todayIso: string,
): ChartedLifecycleStatus {
  if (!fact) return "unknown";
  if (fact.dateDiscarded != null) return "not-current";
  if (fact.usedUpOn != null) return "not-current";
  if (fact.expiryDate != null && fact.expiryDate < todayIso) return "not-current";
  return "current";
}

export type ProbeLotSuggestions = {
  byKey: Record<string, ProbeLotSuggestion>;
  byLabel: Record<string, ProbeLotSuggestion>;
};

export function normalizeProbeLabel(label: string | null | undefined): string {
  return (label ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function resolveProbeLotSuggestion(
  probeKey: string,
  suggestions: ProbeLotSuggestions,
): ProbeLotSuggestion | null {
  if (!probeKey) return null;
  const keyed = suggestions.byKey[probeKey];
  if (keyed) return keyed;
  const opt = findProbeOptionByKey(probeKey);
  if (opt) {
    const labeled = suggestions.byLabel[normalizeProbeLabel(opt.displayLabel)];
    if (labeled) return labeled;
  }
  return null;
}
