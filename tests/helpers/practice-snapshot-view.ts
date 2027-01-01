import type { SnapshotAmount, SnapshotView } from "@/lib/finance/practice-snapshot-view";

/** A synthetic answer of the snapshot's address. Every figure is `amount` unless `over` names it. */
export function practicePeriods(amount: string, back = 0, over: Partial<Record<"booked" | "collected", SnapshotAmount>> = {}): SnapshotView {
  const labels = back === 0 ? ["Today", "This week", "This month"] : ["Yesterday", "Last week", "Last month"];
  return {
    back, olderAllowed: back < 2, currency: "CAD",
    periods: (["today", "week", "month"] as const).map((key, i) => ({ key, label: labels[i]!, dates: `Dates ${back}-${i}`, booked: { amount, notes: [] }, collected: { amount, notes: [] }, ...over })),
  };
}
