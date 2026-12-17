import { known, unknown, type Fact } from "@/lib/dashboard/owner-capacity-model";
import type { Statement } from "@/lib/finance/statement";

import type { CollectedSplit } from "./money-metrics";

export type ReconcileReason = "overview_differs_from_statements" | "clients_and_other_differ_from_statements" | "split_differs_from_statements" | "unreadable_amount";

export type Reconciliation =
  | { reconciled: true; studioCollectedCents: number }
  | { reconciled: false; reason: ReconcileReason; differenceCents: number | null };

const isCents = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n);

export function reconcileWithStatement(args: {
  statement: Statement;
  overviewCollectedCents: number;
  split: CollectedSplit;
  clientsSpendCents: number;
  offDocumentCollectedCents: number;
  noClientCents?: number;
}): Reconciliation {
  const studio = args.statement.all.collectedCents;
  const noClient = args.noClientCents ?? 0;
  if (![studio, args.overviewCollectedCents, args.clientsSpendCents, args.offDocumentCollectedCents, noClient, args.split.totalCents].every(isCents)) {
    return { reconciled: false, reason: "unreadable_amount", differenceCents: null };
  }
  if (args.overviewCollectedCents !== studio) return { reconciled: false, reason: "overview_differs_from_statements", differenceCents: args.overviewCollectedCents - studio };
  if (args.split.totalCents !== studio) return { reconciled: false, reason: "split_differs_from_statements", differenceCents: args.split.totalCents - studio };
  if (args.split.otherBookingsCents !== args.offDocumentCollectedCents) {
    return { reconciled: false, reason: "split_differs_from_statements", differenceCents: args.split.otherBookingsCents - args.offDocumentCollectedCents };
  }
  const parts = args.clientsSpendCents + noClient + args.offDocumentCollectedCents;
  if (parts !== studio) return { reconciled: false, reason: "clients_and_other_differ_from_statements", differenceCents: parts - studio };
  return { reconciled: true, studioCollectedCents: studio };
}

export function figureIfReconciled(r: Reconciliation, cents: number): Fact<number> {
  return r.reconciled ? known(cents) : unknown("These figures do not match the Statements for the same visits, so no total is shown.");
}

export function reconcileMonthSum(args: { windowCollectedCents: number; monthCollectedCents: readonly number[] }): Reconciliation {
  if (!isCents(args.windowCollectedCents) || !args.monthCollectedCents.every(isCents)) return { reconciled: false, reason: "unreadable_amount", differenceCents: null };
  const sum = args.monthCollectedCents.reduce((n, c) => n + c, 0);
  return sum === args.windowCollectedCents
    ? { reconciled: true, studioCollectedCents: sum }
    : { reconciled: false, reason: "overview_differs_from_statements", differenceCents: args.windowCollectedCents - sum };
}
