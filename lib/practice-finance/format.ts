import { formatMinor } from "@/lib/vendor/freshbos/money";

export function money(cents: number, currency: string): string {
  const sign = cents < 0 ? "-" : "";
  const text = formatMinor(Math.abs(cents), 2);
  const [whole, frac] = text.split(".") as [string, string | undefined];
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const symbol = currency.toUpperCase() === "EUR" ? "€" : "$";
  return `${sign}${symbol}${grouped}.${frac ?? "00"}`;
}

export function decimal(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}${formatMinor(Math.abs(cents), 2)}`;
}

export function percentFromBp(bp: number | null): string {
  if (bp === null) return "";
  return `${(bp / 100).toFixed(1)}%`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function monthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return `${MONTHS[m - 1]} ${y}`;
}
export function shortDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export function dayLabel(iso: string): string {
  const [, m, d] = iso.split("-").map(Number) as [number, number, number];
  return `${MONTHS[m - 1]} ${d}`;
}
export function rangeLabel(p: { start: string; end: string }): string {
  if (p.start === p.end) return dayLabel(p.start);
  return p.start.slice(0, 7) === p.end.slice(0, 7) ? `${dayLabel(p.start)} to ${Number(p.end.slice(8))}` : `${dayLabel(p.start)} to ${dayLabel(p.end)}`;
}

export function comparedLabels(a: { start: string; end: string }, b: { start: string; end: string }): readonly [string, string] {
  const year = a.end.slice(0, 4);
  if ([a.start, b.start, b.end].every((d) => d.startsWith(year))) return [rangeLabel(a), rangeLabel(b)];
  const dated = (p: { start: string; end: string }) => (p.start.slice(0, 4) === p.end.slice(0, 4) ? `${rangeLabel(p)}, ${p.end.slice(0, 4)}` : `${shortDate(p.start)} to ${shortDate(p.end)}`);
  return [dated(a), dated(b)];
}

export function columnLabel(c: { key: string; start: string; end: string; wholeMonth: boolean }): string {
  if (c.key === "total") return "Total";
  if (c.wholeMonth) return monthLabel(c.key);
  const [, m, d1] = c.start.split("-").map(Number) as [number, number, number];
  const d2 = Number(c.end.slice(8, 10));
  return `${MONTHS[m - 1]} ${d1} to ${d2}, ${c.start.slice(0, 4)}`;
}
