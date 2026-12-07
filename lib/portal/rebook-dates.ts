export function nextCalendarDay(dateStr: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);

  const asGiven = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(asGiven.getTime()) ||
    asGiven.getUTCFullYear() !== y ||
    asGiven.getUTCMonth() !== m - 1 ||
    asGiven.getUTCDate() !== d
  ) {
    return null;
  }

  const next = new Date(asGiven.getTime() + 24 * 60 * 60 * 1000);
  if (Number.isNaN(next.getTime())) return null;
  return next.toISOString().slice(0, 10);
}
