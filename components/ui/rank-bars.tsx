import { INTERACTIVE_ROW, cx } from "./control-base";
import type { DataTone } from "./data-tone";
import { Opens } from "./opens";
import { Progress } from "./progress";

export type RankRow = { key: string; label: string; value: number | null; sub?: string; tone?: DataTone; href?: string };

export function RankBars({ rows, format, onPick, unit = "" }: { rows: ReadonlyArray<RankRow>; format: (value: number) => string; onPick?: (key: string) => void; unit?: string }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value ?? 0)));
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r) => (
        <li key={r.key}>
          <Opens
            {...(r.href !== undefined ? { href: r.href } : onPick ? { onClick: () => onPick(r.key) } : {})}
            className="flex flex-col gap-1"
            openClassName={cx("-mx-2 -my-1 w-[calc(100%+1rem)] rounded-md px-2 py-1 pointer-coarse:min-h-11", INTERACTIVE_ROW)}
          >
            <span className="flex items-baseline justify-between gap-2 text-sm">
              <b className="font-medium">{r.label}</b>
              <b className="tabular-nums">{r.value === null ? "Not available" : format(r.value) + unit}</b>
            </span>
            {r.value === null ? null : (
              <Progress shareBp={(Math.abs(r.value) * 10_000) / max} tone={r.tone ?? (r.value < 0 ? "negative" : "result")} label={`${r.label} share`} />
            )}
            {r.sub ? <span className="text-xs text-fg-muted">{r.sub}</span> : null}
          </Opens>
        </li>
      ))}
    </ul>
  );
}
