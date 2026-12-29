export const REACTION_TYPES = [
  "none",
  "mild_redness",
  "moderate_redness",
  "swelling",
  "sensitivity",
  "irritation",
  "other",
] as const;

export type ReactionType = (typeof REACTION_TYPES)[number];

export function isReactionType(value: unknown): value is ReactionType {
  return (
    typeof value === "string" &&
    (REACTION_TYPES as readonly string[]).includes(value)
  );
}

const REACTION_LABELS: Record<ReactionType, string> = {
  none: "No visible reaction",
  mild_redness: "Mild redness",
  moderate_redness: "Moderate redness",
  swelling: "Swelling",
  sensitivity: "Sensitivity",
  irritation: "Irritation",
  other: "Other",
};

export function reactionTypeLabel(value: ReactionType): string {
  return REACTION_LABELS[value];
}

export const REACTION_CHIP_LABELS: ReadonlyArray<string> = REACTION_TYPES.map(
  (t) => REACTION_LABELS[t],
);

const LABEL_TO_REACTION = new Map<string, ReactionType>(
  REACTION_TYPES.map((t) => [REACTION_LABELS[t].toLowerCase(), t]),
);

export function isReactionChipLabel(label: string): boolean {
  return LABEL_TO_REACTION.has(label.trim().toLowerCase());
}

export function reactionTypeForLabel(label: string): ReactionType | null {
  return LABEL_TO_REACTION.get(label.trim().toLowerCase()) ?? null;
}

export const SAFETY_RESPONSE_LABELS: ReadonlyArray<string> = [
  "Intense redness",
  "Mild swelling",
  "Moderate swelling",
  "Intense swelling",
  "Redness (erythema)",
  "Slight swelling (edema)",
  "Sensitive skin",
];

const SAFETY_RESPONSE_SET = new Set(
  SAFETY_RESPONSE_LABELS.map((l) => l.toLowerCase()),
);

export function isSafetyResponseLabel(label: string): boolean {
  return SAFETY_RESPONSE_SET.has(label.trim().toLowerCase());
}

export function isClinicalResponseLabel(label: string): boolean {
  return isReactionChipLabel(label) || isSafetyResponseLabel(label);
}

const SAFETY_RESPONSE_SEVERITY_PEER: Readonly<Record<string, ReactionType>> = {
  "intense redness": "moderate_redness",
  "mild swelling": "swelling",
  "moderate swelling": "swelling",
  "intense swelling": "swelling",
  "redness (erythema)": "mild_redness",
  "slight swelling (edema)": "swelling",
  "sensitive skin": "sensitivity",
};

export function safetyResponseSeverityPeer(label: string): ReactionType | null {
  return SAFETY_RESPONSE_SEVERITY_PEER[label.trim().toLowerCase()] ?? null;
}

export const NOTABLE_CODED_REACTION_TYPES: ReadonlyArray<ReactionType> = [
  "moderate_redness",
  "swelling",
  "sensitivity",
  "irritation",
];

const NOTABLE_CODED_TYPES = NOTABLE_CODED_REACTION_TYPES;

const NOTABLE_CODED_SET = new Set<ReactionType>(NOTABLE_CODED_TYPES);

export const NOTABLE_REACTION_LABELS: ReadonlyArray<string> = [
  ...NOTABLE_CODED_TYPES.map((t) => REACTION_LABELS[t]),
  ...SAFETY_RESPONSE_LABELS.filter((l) => {
    const peer = safetyResponseSeverityPeer(l);
    return peer !== null && NOTABLE_CODED_SET.has(peer);
  }),
];

export const TOLERANCE_MIN = 1;
export const TOLERANCE_MAX = 5;

export function isToleranceRating(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= TOLERANCE_MIN &&
    value <= TOLERANCE_MAX
  );
}

export const TOLERANCE_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 5, label: "Comfortable" },
  { value: 4, label: "Mild discomfort" },
  { value: 3, label: "Moderate discomfort" },
  { value: 2, label: "High discomfort" },
  { value: 1, label: "Needed pause / stopped early" },
];

export function toleranceLabel(rating: number): string {
  const opt = TOLERANCE_OPTIONS.find((o) => o.value === rating);
  if (opt) return opt.label;
  return rating <= 1 ? "Needed pause / stopped early" : "Comfortable";
}

export const NUMBING_STATUSES = ["none", "used"] as const;

export type NumbingStatus = (typeof NUMBING_STATUSES)[number];

export function isNumbingStatus(value: unknown): value is NumbingStatus {
  return (
    typeof value === "string" &&
    (NUMBING_STATUSES as readonly string[]).includes(value)
  );
}

const NUMBING_LABELS: Record<NumbingStatus, string> = {
  none: "No numbing used",
  used: "Numbing used",
};

export function numbingStatusLabel(value: NumbingStatus): string {
  return NUMBING_LABELS[value];
}

export function normalizeNumbingNotes(
  status: unknown,
  notes: string | null | undefined,
): string | null {
  if (status !== "used") return null;
  return (notes ?? "").trim() || null;
}

export function numbingDisplay(
  status: unknown,
  notes: string | null | undefined,
): { label: string; note: string | null } | null {
  if (!isNumbingStatus(status)) return null;
  const trimmed = (notes ?? "").trim();
  return {
    label: numbingStatusLabel(status),
    note: status === "used" && trimmed !== "" ? trimmed : null,
  };
}

export const NUMBING_OPTIONS: ReadonlyArray<{
  value: NumbingStatus | "";
  label: string;
}> = [
  { value: "", label: "Not recorded" },
  { value: "none", label: "No numbing used" },
  { value: "used", label: "Numbing used" },
];
