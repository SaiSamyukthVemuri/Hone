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
