// Constraint: Stripe adds the month in UTC, so the day is counted there and only then shown in the reader's time zone.
export function renewalDay(paid: Date, timeZone?: string): string {
  const last = new Date(Date.UTC(paid.getUTCFullYear(), paid.getUTCMonth() + 2, 0)).getUTCDate();
  const next = new Date(paid);
  next.setUTCMonth(paid.getUTCMonth() + 1, Math.min(paid.getUTCDate(), last));
  return next.toLocaleDateString("en-US", { dateStyle: "long", timeZone });
}
