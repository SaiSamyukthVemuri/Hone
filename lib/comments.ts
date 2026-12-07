export function appendComment(existing: string, chip: string): string {
  if (!existing.trim()) return chip;
  const lastToken = existing.split(/,\s*/).pop()?.trim().toLowerCase();
  if (lastToken === chip.toLowerCase()) return existing;
  return `${existing.replace(/\s*,?\s*$/, "")}, ${chip}`;
}

function splitTokens(existing: string): string[] {
  return existing
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

export function isCommentSelected(existing: string, chip: string): boolean {
  const target = chip.trim().toLowerCase();
  return splitTokens(existing).some((t) => t.toLowerCase() === target);
}

export function toggleComment(existing: string, chip: string): string {
  const target = chip.trim().toLowerCase();
  const tokens = splitTokens(existing);
  const next = tokens.some((t) => t.toLowerCase() === target)
    ? tokens.filter((t) => t.toLowerCase() !== target)
    : [...tokens, chip.trim()];
  return next.join(", ");
}
