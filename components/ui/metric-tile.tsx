import type { ReactNode } from "react";

import { INTERACTIVE_CARD, cx } from "./control-base";
import { DataDot } from "./data-dot";
import type { DataTone } from "./data-tone";
import { Opens, type OpensTo } from "./opens";
import { Progress } from "./progress";
import { Skeleton } from "./skeleton";
import { Sparkline } from "./sparkline";
import { Trend } from "./trend";

export type MetricTileSize = "regular" | "compact";
export type MetricTileFoot = "history" | "change" | "note" | "progress" | "none";

const BOX = "flex min-w-0 flex-col rounded-xl border border-line bg-surface";
const LABEL = "flex items-center gap-2 text-xs text-fg-muted";
const FOOT = "flex justify-between gap-2 text-xs text-fg-muted";
const SIZE = {
  regular: { box: "gap-2 p-4", value: "text-2xl", unavailable: "text-base/8", valueLine: "h-8", reserve: "min-h-9 items-start" },
  compact: { box: "gap-1 px-4 py-3", value: "text-xl", unavailable: "text-sm/7", valueLine: "h-7", reserve: "min-h-5 items-start" },
} as const;
const STACKS_ON_PHONE = "max-sm:min-h-10 max-sm:flex-col max-sm:items-start max-sm:gap-1";
const FOOT_ROOM: Record<MetricTileSize, Record<MetricTileFoot, string>> = {
  regular: { history: "min-h-9", change: "min-h-5", note: "min-h-4", progress: "min-h-9", none: "" },
  compact: { history: cx("min-h-5", STACKS_ON_PHONE), change: "min-h-5", note: "min-h-5", progress: "min-h-5", none: "" },
};

export type MetricTileProps = OpensTo & {
  label: string;
  aside?: ReactNode;
  value: Exclude<ReactNode, undefined>;
  unavailable?: string;
  tone?: DataTone;
  change?: { bp: number | null; goodWhenUp?: boolean };
  history?: { values: ReadonlyArray<number | null>; label: string; shape?: "line" | "bars" };
  progress?: { shareBp: number; label: string };
  note?: ReactNode;
  foot?: MetricTileFoot;
  size?: MetricTileSize;
  className?: string;
  "data-testid"?: string;
};

export function MetricTile({ label, aside, value, unavailable, tone, change, history, progress, note, foot, size = "regular", className, ...opens }: MetricTileProps) {
  const s = SIZE[size];
  const room = foot ? FOOT_ROOM[size][foot] : null;
  return (
    <Opens {...opens} className={cx(BOX, s.box, className)} openClassName={INTERACTIVE_CARD}>
      <span className={LABEL}>{tone ? <DataDot tone={tone} /> : null}{label}{aside ? <span className="ml-auto whitespace-nowrap">{aside}</span> : null}</span>
      {value === null ? (
        <strong className={cx("font-medium text-fg-muted", s.unavailable)}>Not available</strong>
      ) : (
        <strong className={cx("font-semibold tabular-nums tracking-tight text-fg", s.value)}>{value}</strong>
      )}
      {value === null ? <span className={cx(FOOT, room ?? s.reserve)}>{unavailable}</span> : progress ? (
        <div className={cx("flex items-center", room)}><Progress shareBp={progress.shareBp} tone={tone ?? "neutral"} label={progress.label} /></div>
      ) : change || history || note || room ? (
        <span className={cx(FOOT, "items-end", room)}>
          {change ? <Trend bp={change.bp} goodWhenUp={change.goodWhenUp} /> : null}
          {note ? <span className="min-w-0 max-w-full">{note}</span> : null}
          {history ? <Sparkline values={history.values} tone={tone ?? "neutral"} label={history.label} size={size} shape={history.shape} /> : null}
        </span>
      ) : null}
    </Opens>
  );
}

export function MetricTileSkeleton({ label, tone, size = "regular", foot = "history", className }: { label?: string; tone?: DataTone; size?: MetricTileSize; foot?: MetricTileFoot; className?: string }) {
  const s = SIZE[size];
  return (
    <div className={cx(BOX, s.box, className)} data-metric-skeleton="">
      <span className={LABEL}>{tone ? <DataDot tone={tone} /> : null}{label ?? <Skeleton className="h-4 w-20" />}</span>
      <span className={cx("flex items-center", s.valueLine)}><Skeleton className="h-5 w-28 max-w-full" /></span>
      {foot === "none" ? null : foot === "progress" ? (
        <span className={cx("flex items-center", FOOT_ROOM[size].progress)}><Skeleton className="h-2.5 w-full rounded-full" /></span>
      ) : (
        <span className={cx("flex items-end justify-between gap-2", FOOT_ROOM[size][foot])}>
          <Skeleton className={foot === "note" ? "h-3 w-24" : "h-5 w-20 rounded-full"} />
          {foot === "history" ? <Skeleton className={size === "regular" ? "h-6 w-28" : "h-4 w-16"} /> : null}
        </span>
      )}
    </div>
  );
}
