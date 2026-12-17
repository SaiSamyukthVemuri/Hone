export function formatSeconds(
  value: number | null | undefined,
): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 1000) / 1000;
  const display = String(rounded);
  const unit = rounded === 1 ? "second" : "seconds";
  return `${display} ${unit}`;
}
