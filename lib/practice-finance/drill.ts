import type { CategorySet } from "./categories";
import { categoryFor, resolveCategory } from "./categories";
import { expenseParts, isLive, type PracticeExpense } from "./expense";
import type { ExternalIncome } from "./income";
import { entryModality, practitionerKey, type ActivityBook, type ModalityKey } from "./profitability";
import type { RevenueEntry } from "./revenue";

export type DrillRow = { readonly id: string; readonly date: string; readonly title: string; readonly detail: string; readonly cents: number; readonly expense?: PracticeExpense };

export type DrillQuery =
  | { kind: "spending"; start: string; end: string; categoryKey?: string }
  | { kind: "income"; start: string; end: string; practitioner?: string; modality?: ModalityKey; source?: "hone" | "external"; categoryKey?: string; gross?: boolean; treatmentsOnly?: boolean; taxSeparated?: boolean };

// Constraint: drill-down rows add up to the figure they open, using the same split and business-use rules.
export function drill(q: DrillQuery, data: { expenses: readonly PracticeExpense[]; entries: readonly RevenueEntry[]; income: readonly ExternalIncome[]; categories: CategorySet; activity: ActivityBook; currency: string; taxSeparated: boolean }): DrillRow[] {
  const cur = data.currency.toUpperCase();
  if (q.kind === "spending") {
    const out: DrillRow[] = [];
    for (const e of data.expenses) {
      if (!isLive(e) || e.currency.toUpperCase() !== cur || e.incurredOn < q.start || e.incurredOn > q.end) continue;
      for (const p of expenseParts(e, data.categories)) {
        if (p.kind !== "operating" || (q.categoryKey && p.categoryKey !== q.categoryKey)) continue;
        out.push({ id: `${e.id}:${p.categoryKey}`, date: e.incurredOn, title: e.vendor ?? categoryFor(p.categoryKey, data.categories).label, detail: categoryFor(p.categoryKey, data.categories).label + (e.lines ? " · part of a split receipt" : ""), cents: p.costCents, expense: e });
      }
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }
  const facts = data.activity.status === "available" ? new Map(data.activity.appointments.map((a) => [a.id, a])) : null;
  const rows: DrillRow[] = [];
  if (q.source !== "external") {
    data.entries.forEach((e, i) => {
      if (e.date < q.start || e.date > q.end) return;
      if (q.treatmentsOnly && e.feeOnly) return;
      if (q.practitioner && practitionerKey(e) !== q.practitioner) return;
      if (q.modality && entryModality(e, facts).key !== q.modality) return;
      const cents = q.gross ? e.grossCollectedCents : e.netCollectedCents - ((q.taxSeparated ?? data.taxSeparated) ? e.taxCollectedCents ?? 0 : 0);
      rows.push({ id: e.appointmentId ?? `visit-${i}`, date: e.date, title: e.feeOnly ? "Cancellation or no-show fee" : "Visit", detail: `${e.practitioner}${e.refundsCents ? " · refund applied" : ""}`, cents });
    });
  }
  if (q.source !== "hone" && !q.practitioner && !q.modality) {
    for (const x of data.income) {
      if (x.voidedAt !== null || x.currency.toUpperCase() !== cur || x.receivedOn < q.start || x.receivedOn > q.end) continue;
      const category = resolveCategory(x.categoryKey, data.categories);
      if (q.categoryKey && q.categoryKey !== category.key) continue;
      rows.push({ id: x.id, date: x.receivedOn, title: x.description ?? "Income recorded outside Hone", detail: category.label, cents: x.amountCents - ((q.taxSeparated ?? data.taxSeparated) && !q.gross ? x.taxCents : 0) });
    }
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}
