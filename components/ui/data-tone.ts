import type { StatusTone } from "./status-pill";

export type DataTone = "positive" | "attention" | "negative" | "result" | "comparison" | "neutral";

export const DATA_COLOR: Record<DataTone, string> = {
  positive: "var(--color-data-positive)",
  attention: "var(--color-data-attention)",
  negative: "var(--color-data-negative)",
  result: "var(--color-data-result)",
  comparison: "var(--color-data-comparison)",
  neutral: "var(--color-data-neutral)",
};

export const DATA_TEXT: Record<DataTone, string> = {
  positive: "text-data-positive-fg",
  attention: "text-data-attention-fg",
  negative: "text-data-negative-fg",
  result: "text-data-result-fg",
  comparison: "text-data-comparison",
  neutral: "text-data-neutral-fg",
};

export const STATUS_DATA_TONE: Record<StatusTone, DataTone> = {
  success: "positive",
  warning: "attention",
  danger: "negative",
  info: "result",
  neutral: "neutral",
};

const SERIES: readonly DataTone[] = ["result", "positive", "attention", "comparison", "negative", "neutral"];

export function seriesTone(index: number): DataTone {
  return SERIES[index % SERIES.length]!;
}

export const DATA_EASE =
  "transition-[clip-path,background-color,stroke-dasharray,stroke-dashoffset,stroke-width,opacity] duration-(--hone-duration-ui) ease-out motion-reduce:duration-[1ms]";
