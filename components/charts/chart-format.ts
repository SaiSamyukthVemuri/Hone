import { money } from "@/lib/practice-finance/format";

export type ChartFormat = ((value: number) => string) | { currency: string } | { one: string; many: string };

export function chartFormatter(format: ChartFormat): (value: number) => string {
  if (typeof format === "function") return format;
  if ("currency" in format) return (cents) => money(cents, format.currency);
  return (count) => `${count} ${count === 1 ? format.one : format.many}`;
}
