import type { ReactNode } from "react";

import { INTERACTIVE_CARD, cx } from "./control-base";
import { DataDot } from "./data-dot";
import type { DataTone } from "./data-tone";
import { Opens, type OpensTo } from "./opens";
import { Skeleton } from "./skeleton";
import { Sparkline } from "./sparkline";
import { Trend } from "./trend";

export type MetricTileSize = "regular" | "compact";

const BOX = "flex min-w-0 flex-col rounded-xl border border-line bg-surface";
const LABEL = "flex items-center gap-2 text-xs text-fg-muted";
const FOOT = "flex justify-between gap-2 text-xs text-fg-muted";
const SIZE = {
  regular: { box: "gap-2 p-4", value: "text-2xl", unavailable: "text-base/8", valueLine: "h-8", history: "h-9", reserve: "min-h-9 items-start" },
  compact: { box: "gap-1 px-4 py-3", value: "text-xl", unavailable: "text-sm/7", valueLine: "h-7", history: "h-5", reserve: "min-h-5 items-start" },
} as const;

export type MetricTileProps = OpensTo & {
  label: string;
  value: string | null;
  unavailable?: string;
  tone?: DataTone;
  change?: { bp: number | null; goodWhenUp?: boolean };
  history?: { values: ReadonlyArray<number | null>; label: string; shape?: "line" | "bars" };
  note?: ReactNode;
  size?: MetricTileSize;
  className?: string;
  "data-testid"?: string;
};

export function MetricTile({ label, value, unavailable, tone, change, history, note, size = "regular", className, ...opens }: MetricTileProps) {
  const s = SIZE[size];
  return (
    <Opens {...opens} className={cx(BOX, s.box, className)} openClassName={INTERACTIVE_CARD}>
      <span className={LABEL}>{tone ? <DataDot tone={tone} /> : null}{label}</span>
      {value === null ? (
        <strong className={cx("font-medium text-fg-muted", s.unavailable)}>Not available</strong>
      ) : (
        <strong className={cx("font-semibold tabular-nums tracking-tight text-fg", s.value)}>{value}</strong>
      )}
      {value === null ? <span className={cx(FOOT, s.reserve)}>{unavailable}</span> : change || history || note ? (
        <span className={cx(FOOT, "items-end")}>
          {change ? <Trend bp={change.bp} goodWhenUp={change.goodWhenUp} /> : null}
          {note ? <span className="min-w-0">{note}</span> : null}
          {history ? <Sparkline values={history.values} tone={tone ?? "neutral"} label={history.label} size={size} shape={history.shape} /> : null}
        </span>
      ) : null}
    </Opens>
  );
}

export function MetricTileSkeleton({ label, tone, size = "regular", foot = "history", className }: { label?: string; tone?: DataTone; size?: MetricTileSize; foot?: "history" | "change" | "note" | "none"; className?: string }) {
  const s = SIZE[size];
  return (
    <div className={cx(BOX, s.box, className)} data-metric-skeleton="">
      <span className={LABEL}>{tone ? <DataDot tone={tone} /> : null}{label ?? <Skeleton className="h-4 w-20" />}</span>
      <span className={cx("flex items-center", s.valueLine)}><Skeleton className="h-5 w-28 max-w-full" /></span>
      {foot === "none" ? null : (
        <span className={cx("flex items-end justify-between gap-2", foot === "history" ? s.history : foot === "change" ? "h-5" : "h-4")}>
          <Skeleton className={foot === "note" ? "h-3 w-24" : "h-5 w-20 rounded-full"} />
          {foot === "history" ? <Skeleton className={size === "regular" ? "h-6 w-28" : "h-4 w-16"} /> : null}
        </span>
      )}
    </div>
  );
}
