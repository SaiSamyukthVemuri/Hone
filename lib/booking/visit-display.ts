export function cityFromTimeZone(timeZone: string): string {
  const last = timeZone.split("/").pop() ?? timeZone;
  return last.replace(/_/g, " ");
}

export function dueTodayLine(priceCents: number | null | undefined): string {
  if (typeof priceCents !== "number" || !Number.isFinite(priceCents) || priceCents < 0) return "$0 due today";
  const dollars = priceCents % 100 === 0 ? `${priceCents / 100}` : (priceCents / 100).toFixed(2);
  return `$${dollars} before tax · $0 due today`;
}
