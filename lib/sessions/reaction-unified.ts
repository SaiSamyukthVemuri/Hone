import { normalizeChips } from "@/lib/observation-chips";
import {
  REACTION_TYPES,
  isClinicalResponseLabel,
  isReactionType,
  reactionTypeForLabel,
  reactionTypeLabel,
  safetyResponseSeverityPeer,
  NOTABLE_REACTION_LABELS,
  type ReactionType,
} from "@/lib/sessions/clinical-response";

// Keep the existing safety order between response families. Resolve ties
// only from explicit, known grades, never from free text or the pass order.
const RECORDED_GRADES = new Map([
  ["slight swelling (edema)", 1],
  ["mild swelling", 2],
  ["moderate swelling", 3],
  ["intense swelling", 4],
  ["moderate redness", 3],
  ["intense redness", 4],
]);

function severityRank(label: string): number {
  const t = reactionTypeForLabel(label) ?? safetyResponseSeverityPeer(label);
  if (!t || t === "other") return -1;
  return REACTION_TYPES.indexOf(t);
}

function recordedGrade(label: string): number {
  return RECORDED_GRADES.get(label.trim().toLowerCase()) ?? 0;
}

export function reactionLabelsFromChips(observationChips: unknown): string[] {
  return normalizeChips(observationChips).filter((c) =>
    isClinicalResponseLabel(c),
  );
}

export function unifiedReactionLabels(
  reactionType: string | null | undefined,
  observationChipsList: ReadonlyArray<unknown>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (label: string) => {
    const k = label.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(label);
    }
  };
  if (reactionType && isReactionType(reactionType)) {
    add(reactionTypeLabel(reactionType as ReactionType));
  }
  for (const chips of observationChipsList) {
    for (const label of reactionLabelsFromChips(chips)) add(label);
  }
  return out;
}

export function effectiveReactionLabel(
  reactionType: string | null | undefined,
  observationChipsList: ReadonlyArray<unknown>,
): string | null {
  const labels = unifiedReactionLabels(reactionType, observationChipsList);
  if (labels.length === 0) return null;
  const noneLabel = reactionTypeLabel("none").toLowerCase();
  const real = labels.find((l) => l.toLowerCase() !== noneLabel);
  return real ?? labels[0];
}

export function notableReactionLabel(
  reactionType: string | null | undefined,
  observationChipsList: ReadonlyArray<unknown>,
): string | null {
  return strongestNotableReaction(unifiedReactionLabels(reactionType, observationChipsList));
}

const notable = new Set(NOTABLE_REACTION_LABELS.map((l) => l.toLowerCase()));

export function strongestNotableReaction(labels: readonly (string | null)[]): string | null {
  let best: string | null = null;
  let bestRank = -1;
  for (const label of labels) {
    if (!label || !notable.has(label.toLowerCase())) continue;
    const rank = severityRank(label);
    if (rank > bestRank || (best && rank === bestRank && recordedGrade(label) > recordedGrade(best))) {
      bestRank = rank;
      best = label;
    }
  }
  return best;
}

export function hasAnyReaction(
  reactionType: string | null | undefined,
  observationChipsList: ReadonlyArray<unknown>,
): boolean {
  return unifiedReactionLabels(reactionType, observationChipsList).length > 0;
}
