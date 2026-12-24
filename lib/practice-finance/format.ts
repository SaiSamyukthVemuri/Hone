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

export function rangeText(p: { start: string; end: string }): string {
  const [y, m, d1] = p.start.split("-").map(Number) as [number, number, number];
  if (p.start === p.end) return shortDate(p.start);
  if (p.start.slice(0, 7) === p.end.slice(0, 7)) return `${MONTHS[m - 1]} ${d1} to ${Number(p.end.slice(8, 10))}, ${y}`;
  return `${y === Number(p.end.slice(0, 4)) ? `${MONTHS[m - 1]} ${d1}` : shortDate(p.start)} to ${shortDate(p.end)}`;
}

export function columnLabel(c: { key: string; start: string; end: string; wholeMonth: boolean }): string {
  if (c.key === "total") return "Total";
  if (c.wholeMonth) return monthLabel(c.key);
  const [, m, d1] = c.start.split("-").map(Number) as [number, number, number];
  const d2 = Number(c.end.slice(8, 10));
  return `${MONTHS[m - 1]} ${d1} to ${d2}, ${c.start.slice(0, 4)}`;
}
