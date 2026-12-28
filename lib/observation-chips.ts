import { COMMON_COMMENTS } from "@/lib/constants";
import {
  REACTION_CHIP_LABELS,
  isReactionType,
  isReactionChipLabel,
  isClinicalResponseLabel,
  reactionTypeLabel,
  type ReactionType,
} from "@/lib/sessions/clinical-response";

const NO_REACTION_LABEL = reactionTypeLabel("none");

export const MERGED_OBSERVATION_CHIPS: ReadonlyArray<string> = (() => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of [...COMMON_COMMENTS, ...REACTION_CHIP_LABELS]) {
    const k = c.trim().toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      out.push(c);
    }
  }
  return out;
})();

export const OBSERVATION_CHIPS: ReadonlyArray<string> = MERGED_OBSERVATION_CHIPS;

const CANONICAL = new Map<string, string>(
  OBSERVATION_CHIPS.map((c) => [c.trim().toLowerCase(), c]),
);

export const OBSERVATION_CHIP_ALIASES: Readonly<Record<string, string>> = {
  "hyper-pigmentation": "Hyperpigmentation",
  "hyper pigmentation": "Hyperpigmentation",
  erythema: "Redness (erythema)",
  redness: "Redness (erythema)",
  "slight edema": "Slight swelling (edema)",
  "slight swelling": "Slight swelling (edema)",
};

function canonicalFor(token: string): string | undefined {
  const key = token.trim().toLowerCase();
  const direct = CANONICAL.get(key);
  if (direct) return direct;
  const aliased = OBSERVATION_CHIP_ALIASES[key];
  return aliased ? CANONICAL.get(aliased.trim().toLowerCase()) : undefined;
}

export function normalizeChips(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of value) {
    if (typeof v !== "string") continue;
    const canon = canonicalFor(v);
    if (canon && !seen.has(canon)) {
      seen.add(canon);
      out.push(canon);
    }
  }
  return out;
}

// Constraint: A word in a note can describe an absent finding.
export function recordedFindings(observationChips: unknown, comments: string | null | undefined) {
  return { chips: normalizeChips(observationChips), note: comments ?? "" };
}

export function resolveDisplayChips(
  observationChips: unknown,
  comments: string | null | undefined,
): { chips: string[]; note: string } {
  const structured = normalizeChips(observationChips);
  if (structured.length > 0) {
    return { chips: structured, note: (comments ?? "").trim() };
  }
  const { chips, freeText } = hydrateLegacyChips(comments);
  return { chips, note: freeText };
}

export type StoredChipsVerificationFailure =
  | "not-array"
  | "non-string-member"
  | "noncanonical"
  | "duplicate"
  | "missing"
  | "unexpected";

export type StoredChipsVerification =
  | { ok: true }
  | { ok: false; reason: StoredChipsVerificationFailure };

export function verifyStoredChips(
  raw: unknown,
  expected: readonly string[],
): StoredChipsVerification {
  if (!Array.isArray(raw)) return { ok: false, reason: "not-array" };
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== "string") return { ok: false, reason: "non-string-member" };
    const canon = canonicalFor(v);
    if (!canon || canon !== v) return { ok: false, reason: "noncanonical" };
    if (seen.has(v)) return { ok: false, reason: "duplicate" };
    seen.add(v);
  }
  const exp = new Set(expected);
  for (const e of exp) {
    if (!seen.has(e)) return { ok: false, reason: "missing" };
  }
  if (seen.size !== exp.size) return { ok: false, reason: "unexpected" };
  return { ok: true };
}

export function isChipSelected(
  chips: readonly string[],
  chip: string,
): boolean {
  const target = chip.trim().toLowerCase();
  return chips.some((c) => c.toLowerCase() === target);
}

export function toggleChip(chips: readonly string[], chip: string): string[] {
  const canon = canonicalFor(chip);
  if (!canon) return [...chips];
  return isChipSelected(chips, canon)
    ? chips.filter((c) => c.toLowerCase() !== canon.toLowerCase())
    : [...chips, canon];
}

export function toggleFindingChip(chips: readonly string[], chip: string): string[] {
  const next = toggleChip(chips, chip);
  const selected = canonicalFor(chip);
  if (!selected || !isChipSelected(next, selected) || !isClinicalResponseLabel(selected)) return next;
  if (selected === NO_REACTION_LABEL) {
    return next.filter((c) => !isClinicalResponseLabel(c) || c === NO_REACTION_LABEL);
  }
  return next.filter((c) => c.trim().toLowerCase() !== NO_REACTION_LABEL.toLowerCase());
}

export function mergeReactionIntoChips(
  observationChips: unknown,
  reactionType: string | null | undefined,
): string[] {
  const chips = normalizeChips(observationChips);
  if (reactionType && isReactionType(reactionType)) {
    const label = reactionTypeLabel(reactionType as ReactionType);
    if (!isChipSelected(chips, label)) chips.push(label);
  }
  return chips;
}

export function hydrateLegacyChips(comments: string | null | undefined): {
  chips: string[];
  freeText: string;
} {
  const tokens = (comments ?? "").split(",").map((t) => t.trim());
  const chips: string[] = [];
  const rest: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (tok.length === 0) continue;
    const canon = canonicalFor(tok);
    if (canon && !isReactionChipLabel(canon)) {
      if (!seen.has(canon)) {
        seen.add(canon);
        chips.push(canon);
      }
    } else {
      rest.push(tok);
    }
  }
  return { chips, freeText: rest.join(", ") };
}

export type ObservationChipGroupKey = "redness" | "swelling" | "sensitivity" | "more";
export type ObservationChipGroup = { key: ObservationChipGroupKey; label: string; chips: string[] };

const GROUP_LABELS: ReadonlyArray<[ObservationChipGroupKey, string]> = [
  ["redness", "Redness"],
  ["swelling", "Swelling"],
  ["sensitivity", "Sensitivity"],
  ["more", "Other observations"],
];

const CHIP_GROUP: Readonly<Record<string, ObservationChipGroupKey>> = {
  "redness (erythema)": "redness",
  "mild redness": "redness",
  "moderate redness": "redness",
  "slight swelling (edema)": "swelling",
  swelling: "swelling",
  "sensitive skin": "sensitivity",
  sensitivity: "sensitivity",
};

export type FindingRow = { key: string; label: string; chips: string[] };

const FOLLICLE = ["coarse hair", "fine hair", "deep follicles", "curved follicles", "shallow follicles", "dehydrated follicles"];
const GROWTH = ["lots of anagen", "lots of catagen", "lots of telogen"];

export function findingRows(group: ObservationChipGroup, split: boolean): FindingRow[] {
  if (!split || group.key !== "more") return [group];
  const of = (names: readonly string[]) => names.flatMap((name) => group.chips.filter((c) => c.trim().toLowerCase() === name));
  return [
    { key: "hair", label: "Hair & follicle", chips: of(FOLLICLE) },
    { key: "growth", label: "Growth", chips: of(GROWTH) },
    { key: group.key, label: "Other", chips: group.chips.filter((c) => ![...FOLLICLE, ...GROWTH].includes(c.trim().toLowerCase())) },
  ].filter((row) => row.chips.length > 0);
}

export function observationChipGroups(chips: ReadonlyArray<string>): ObservationChipGroup[] {
  const buckets = new Map<ObservationChipGroupKey, string[]>(GROUP_LABELS.map(([k]) => [k, []]));
  for (const c of chips) buckets.get(CHIP_GROUP[c.trim().toLowerCase()] ?? "more")!.push(c);
  return GROUP_LABELS.filter(([k]) => buckets.get(k)!.length > 0).map(([key, label]) => ({ key, label, chips: buckets.get(key)! }));
}
