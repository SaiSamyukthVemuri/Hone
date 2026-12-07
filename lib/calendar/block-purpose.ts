export const BLOCK_PURPOSE_GROUPS = ["rest", "work", "away"] as const;
export type BlockPurposeGroup = (typeof BLOCK_PURPOSE_GROUPS)[number];

export type BlockPurpose = { group: BlockPurposeGroup; glyph: string; accent: string };

const REST: BlockPurpose = { group: "rest", glyph: "☕", accent: "#6B8F71" };
const WORK: BlockPurpose = { group: "work", glyph: "✎", accent: "#5B7FA6" };
const AWAY: BlockPurpose = { group: "away", glyph: "⊘", accent: "#8C8579" };

const BY_NAME: Record<string, BlockPurpose> = {
  lunch: REST,
  break: REST,
  admin: WORK,
  meeting: WORK,
  training: WORK,
  personal: AWAY,
  emergency: AWAY,
  other: AWAY,
};

export function blockPurpose(name: string | null | undefined, opts: { recurring?: boolean } = {}): BlockPurpose {
  const key = (name ?? "").trim().toLowerCase();
  const known = BY_NAME[key];
  if (known) return key === "other" && opts.recurring ? REST : known;
  return opts.recurring ? REST : AWAY;
}
