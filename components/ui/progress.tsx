import { CHART_MARK, cx } from "./control-base";
import { DATA_COLOR, type DataTone } from "./data-tone";

export function Progress({ shareBp, tone, label }: { shareBp: number; tone: DataTone; label: string }) {
  const pct = Math.max(0, Math.min(100, shareBp / 100));
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className="h-2.5 w-full overflow-hidden rounded-full bg-surface-sunken">
      <div className={cx("h-full w-full rounded-full", CHART_MARK)} style={{ clipPath: `inset(0 ${100 - pct}% 0 0 round 999px)`, background: DATA_COLOR[tone] }} />
    </div>
  );
}
