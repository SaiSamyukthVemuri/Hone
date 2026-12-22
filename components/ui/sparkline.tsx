import { cx } from "./control-base";
import { DATA_COLOR, type DataTone } from "./data-tone";

const SIZE = {
  regular: { box: "h-9 w-28 shrink-0", stroke: 2.4 },
  compact: { box: "h-5 w-16 min-w-0", stroke: 3.2 },
} as const;

export function Sparkline({ values, tone, label, size = "regular" }: { values: ReadonlyArray<number | null>; tone: DataTone; label: string; size?: keyof typeof SIZE }) {
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 2) return null;
  const min = Math.min(...known);
  const max = Math.max(...known);
  const d = values.map((v, i) => (v === null ? "" : `${i > 0 && values[i - 1] !== null ? "L" : "M"}${(3 + (106 * i) / Math.max(1, values.length - 1)).toFixed(1)},${(32 - (27 * (v - min)) / (max - min || 1)).toFixed(1)}`)).join(" ");
  return (
    <svg viewBox="0 0 112 36" role="img" aria-label={label} className={cx(SIZE[size].box)}>
      <path d={d} fill="none" stroke={DATA_COLOR[tone]} strokeWidth={SIZE[size].stroke} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
