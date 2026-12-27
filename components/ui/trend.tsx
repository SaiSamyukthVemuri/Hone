import { StatusPill } from "./status-pill";

export function Trend({ bp, goodWhenUp = true }: { bp: number | null; goodWhenUp?: boolean }) {
  if (bp === null) return <span className="text-xs text-fg-muted">No comparison</span>;
  const good = bp === 0 ? null : bp > 0 === goodWhenUp;
  const word = bp > 0 ? "Up" : bp < 0 ? "Down" : "No change";
  return (
    <StatusPill tone={good === null ? "neutral" : good ? "success" : "danger"} className="gap-1">
      {bp === 0 ? null : <span aria-hidden="true">{bp > 0 ? "▲" : "▼"}</span>}
      <span>{word}{bp === 0 ? "" : ` ${Math.abs(bp / 100).toFixed(1)}%`}</span>
    </StatusPill>
  );
}
