// Constraint: Stripe renews on the same day of the next month, or on its last day when that month is shorter.
export function renewalDay(paid: Date): string {
  const last = new Date(paid.getFullYear(), paid.getMonth() + 2, 0).getDate();
  const next = new Date(paid.getFullYear(), paid.getMonth() + 1, Math.min(paid.getDate(), last));
  return next.toLocaleDateString("en-US", { dateStyle: "long" });
}
