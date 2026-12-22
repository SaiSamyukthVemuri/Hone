import { LineMark, LineReadout } from "@/components/charts/line-readout";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { DATA_COLOR, type DataTone } from "@/components/ui/data-tone";
import { areaPathD, drawnValues, isolatedPoints, lineLayout, linePathD, niceAxis, segmentShares, truncateLabel } from "@/lib/business-analytics/chart-geometry";

export type ChartPoint = { key: string; label: string; value: number };

const INK = "var(--color-fg)";
const INK_SOFT = DATA_COLOR.neutral;
const GRID = "var(--color-line)";
const AXIS_TEXT = "var(--color-fg-muted)";

const W = 640;
const H = 220;
const PAD = { left: 64, right: 12, top: 8, bottom: 34 };
const TICK_CHAR_W = 6.6;
export const tickMargin = (labels: readonly string[]): number => Math.max(PAD.left, Math.ceil(Math.max(0, ...labels.map((l) => l.length)) * TICK_CHAR_W) + 14);

export function LineChart({
  idPrefix,
  title,
  caption,
  valueHeading,
  currentName,
  previousName,
  points,
  previous,
  formatValue,
  formatTick,
  maxLabelChars = 7,
  openData = false,
  tone,
}: {
  idPrefix: string;
  title: string;
  caption: string;
  valueHeading: string;
  currentName: string;
  previousName: string;
  points: readonly ChartPoint[];
  previous: readonly number[] | null;
  formatValue: (v: number) => string;
  formatTick: (v: number) => string;
  maxLabelChars?: number;
  openData?: boolean;
  tone?: DataTone;
}) {
  const lineTone = openData ? undefined : tone;
  const previousTone: DataTone | undefined = lineTone ? "comparison" : undefined;
  const ink = lineTone ? DATA_COLOR[lineTone] : INK;
  const inkSoft = previousTone ? DATA_COLOR[previousTone] : INK_SOFT;
  const plotH = H - PAD.top - PAD.bottom;
  const max = Math.max(0, ...drawnValues(points.map((p) => p.value), points.length).map((v) => v ?? 0), ...drawnValues(previous ?? [], points.length).map((v) => v ?? 0));
  const axis = niceAxis(max, 4);
  const left = tickMargin(axis.ticks.map((t) => formatTick(t)));
  const plotW = W - left - PAD.right;
  const slots = points.length;
  const cur = lineLayout(points.map((p) => p.value), axis, slots, plotW, plotH);
  const prev = previous ? lineLayout(previous, axis, slots, plotW, plotH) : [];
  const every = Math.max(1, Math.ceil(slots / 8));
  const titleId = `${idPrefix}-title`;
  const descId = `${idPrefix}-desc`;
  const series = [{ name: currentName, tone: lineTone }, ...(previous ? [{ name: previousName, dashed: true, tone: previousTone }] : [])];
  const onChart = (line: ReturnType<typeof lineLayout>, i: number) => {
    const at = line[i];
    return at ? ((PAD.top + at.y) / H) * 100 : null;
  };
  const readout = points.map((p, i) => ({
    key: p.key,
    label: p.label,
    x: ((left + (slots === 1 ? plotW / 2 : (i * plotW) / (slots - 1))) / W) * 100,
    values: [
      { text: formatValue(p.value), y: onChart(cur, i) },
      ...(previous ? [i < previous.length ? { text: formatValue(previous[i]), y: onChart(prev, i) } : { text: "not in the comparison period", y: null }] : []),
    ],
  }));
  const drawing = (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${titleId} ${descId}`} className="block h-auto w-full max-w-full">
      <title id={titleId}>{title}</title>
      <desc id={descId}>{caption}</desc>
      <g transform={`translate(${left} ${PAD.top})`}>
        {axis.ticks.map((t) => {
          const y = plotH - (t / axis.max) * plotH;
          return (
            <g key={t}>
              <line x1={0} x2={plotW} y1={y} y2={y} stroke={GRID} strokeWidth={1} />
              <text x={-8} y={y + 4} textAnchor="end" fontSize={11} fill={AXIS_TEXT}>{formatTick(t)}</text>
            </g>
          );
        })}
        <path d={areaPathD(cur, plotH)} data-area="current" fill={ink} fillOpacity={0.06} stroke="none" />
        {previous ? <path d={linePathD(prev)} fill="none" stroke={inkSoft} strokeWidth={2} strokeDasharray="5 3" strokeLinejoin="round" strokeLinecap="round" /> : null}
        <path d={linePathD(cur)} fill="none" stroke={ink} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
        {previous ? isolatedPoints(prev).map((p, i) => <circle key={`pp${i}`} data-isolated="previous" cx={p.x} cy={p.y} r={3.5} fill={inkSoft} />) : null}
        {isolatedPoints(cur).map((p, i) => <circle key={`cp${i}`} data-isolated="current" cx={p.x} cy={p.y} r={3.5} fill={ink} />)}
        {points.map((p, i) =>
          (i % every === 0 && (i === slots - 1 || slots - 1 - i >= Math.ceil(every / 2) + 1 || every === 1)) || i === slots - 1 ? (
            <text key={p.key} x={slots === 1 ? plotW / 2 : (i * plotW) / (slots - 1)} y={plotH + 18} textAnchor={slots === 1 ? "middle" : i === 0 ? "start" : i === slots - 1 ? "end" : "middle"} fontSize={11} fill={AXIS_TEXT}>
              {truncateLabel(p.label, maxLabelChars)}
            </text>
          ) : null,
        )}
      </g>
    </svg>
  );
  return (
    <div className="space-y-3">
      {openData ? (
        <>
          <ul className="flex flex-wrap gap-4 text-xs text-fg-muted" aria-label="Chart key">
            {series.map((s) => <li key={s.name} className="flex items-center gap-2"><LineMark dashed={s.dashed} tone={s.tone} />{s.name}</li>)}
          </ul>
          {drawing}
        </>
      ) : (
        <LineReadout
          label={`${title}, one point at a time`}
          series={series}
          points={readout}
          plot={{ left: (left / W) * 100, right: (PAD.right / W) * 100, top: (PAD.top / H) * 100, bottom: (PAD.bottom / H) * 100 }}
        >
          {drawing}
        </LineReadout>
      )}
      <details open={openData} className="text-sm" data-chart-data="">
        <summary className={cx("w-fit cursor-pointer py-3.5 text-xs text-fg-muted underline pointer-fine:py-1", FOCUS_RING)}>View chart data</summary>
        <table className="mt-2 w-full text-left text-sm">
          <caption className="pb-1 text-left text-xs text-fg-muted">{caption}</caption>
          <thead>
            <tr className="border-b border-line text-fg-muted">
              <th scope="col" className="py-1 pr-3 font-medium">Period</th>
              <th scope="col" className="py-1 pr-3 text-right font-medium">{valueHeading}, {currentName}</th>
              {previous ? <th scope="col" className="py-1 text-right font-medium">{valueHeading}, {previousName}</th> : null}
            </tr>
          </thead>
          <tbody>
            {points.map((p, i) => (
              <tr key={p.key} className="border-b border-line/60">
                <th scope="row" className="whitespace-nowrap py-1 pr-3 font-normal text-fg">{p.label}</th>
                <td className="py-1 pr-3 text-right tabular-nums text-fg">{formatValue(p.value)}</td>
                {previous ? (
                  <td className="py-1 text-right tabular-nums text-fg">
                    {i < previous.length ? formatValue(previous[i]) : <span aria-label="not in the comparison period">N/A</span>}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

export function Donut({ idPrefix, title, centre, parts }: { idPrefix: string; title: string; centre: string; parts: ReadonlyArray<{ key: string; label: string; value: number; tone: DataTone | "ink" | "soft" }> }) {
  const color = (tone: DataTone | "ink" | "soft" | undefined) => (tone === "ink" ? INK : tone === undefined || tone === "soft" ? INK_SOFT : DATA_COLOR[tone]);
  const R = 52;
  const C = 2 * Math.PI * R;
  const shares = segmentShares(parts.map((p) => ({ key: p.key, value: p.value })));
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center gap-5">
      <svg viewBox="0 0 140 140" width="132" height="132" role="img" aria-labelledby={`${idPrefix}-title`} className="shrink-0">
        <title id={`${idPrefix}-title`}>{title}</title>
        <circle cx="70" cy="70" r={R} fill="none" stroke={GRID} strokeWidth="14" />
        {shares.map((s) => {
          const tone = color(parts.find((p) => p.key === s.key)?.tone);
          const dash = s.fraction * C;
          const el = <circle key={s.key} cx="70" cy="70" r={R} fill="none" stroke={tone} strokeWidth="14" strokeDasharray={`${dash} ${C - dash}`} strokeDashoffset={-offset} transform="rotate(-90 70 70)" />;
          offset += dash;
          return el;
        })}
        <text x="70" y="77" textAnchor="middle" fontSize="22" fontWeight="600" fill={INK}>{centre}</text>
      </svg>
      <ul className="space-y-1 text-sm text-fg">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-2">
            <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: color(p.tone) }} />
            {p.value} {p.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
