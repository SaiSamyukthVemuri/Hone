import type { QuickbooksRow } from "@/lib/finance/quickbooks-export";
import { rowsToCsv } from "@/lib/csv";

import { categoryFor, PAYMENT_METHODS } from "./categories";
import { expenseCostCents, expenseKind, isLive, recoverableTaxCents, type PracticeExpense } from "./expense";
import { decimal, monthLabel, percentFromBp } from "./format";
import type { ProfitAndLoss } from "./profit-and-loss";

export type AccountantExportInput = {
  studioName: string;
  currency: string;
  taxLabel: string;
  fromLocal: string;
  toLocal: string;
  pnl: ProfitAndLoss;
  expenses: readonly PracticeExpense[];
  payments: readonly QuickbooksRow[] | null;
  outstanding: ReadonlyArray<{ visitDate: string; balanceCents: number; ageDays: number }> | null;
  receiptFileName: (e: PracticeExpense) => string | null;
};

export type ExportFile = { name: string; text: string };

const METHOD = new Map(PAYMENT_METHODS.map((m) => [m.key, m.label] as const));

export function expenseLedgerCsv(expenses: readonly PracticeExpense[], receiptFileName: (e: PracticeExpense) => string | null): string {
  const headers = ["Date", "Vendor", "Category", "Type", "Total paid", "Tax on receipt", "Tax marked recoverable", "Business use %", "Cost in profit and loss", "Recoverable tax (business share)", "Paid with", "Currency", "Receipt file", "Notes"];
  const rows = expenses
    .filter(isLive)
    .slice()
    .sort((a, b) => a.incurredOn.localeCompare(b.incurredOn) || a.id.localeCompare(b.id))
    .map((e) => ({
      Date: e.incurredOn,
      Vendor: e.vendor ?? "",
      Category: categoryFor(e.categoryKey).label,
      Type: expenseKind(e) === "equipment" ? "Equipment" : "Operating",
      "Total paid": decimal(e.totalCents),
      "Tax on receipt": decimal(e.taxCents),
      "Tax marked recoverable": e.taxRecoverable ? "Yes" : "No",
      "Business use %": String(e.businessUsePercent),
      "Cost in profit and loss": decimal(expenseCostCents(e)),
      "Recoverable tax (business share)": decimal(recoverableTaxCents(e)),
      "Paid with": METHOD.get(e.paymentMethod) ?? e.paymentMethod,
      Currency: e.currency,
      "Receipt file": receiptFileName(e) ?? "",
      Notes: e.notes ?? "",
    }));
  return rowsToCsv(headers, rows);
}

export function profitAndLossCsv(pnl: ProfitAndLoss): string {
  const cols = [...pnl.months, pnl.total];
  const headers = ["Line", ...pnl.months.map((m) => monthLabel(m.month)), "Total"];
  const lineKeys = new Map<string, string>();
  for (const c of cols) for (const l of c.operating) lineKeys.set(l.key, l.label);
  const row = (label: string, pick: (c: (typeof cols)[number]) => string) => {
    const r: Record<string, string> = { Line: label };
    pnl.months.forEach((c, i) => { r[headers[i + 1] as string] = pick(c); });
    r.Total = pick(pnl.total);
    return r;
  };
  const rows = [
    row("Collected for treatments (before refunds)", (c) => decimal(c.grossCollectedCents)),
    row("Refunds", (c) => decimal(-c.refundsCents)),
    row("Sales tax collected", (c) => (c.taxCollectedCents === null ? "not available" : decimal(-c.taxCollectedCents))),
    row("Net revenue", (c) => decimal(c.netRevenueCents)),
    ...[...lineKeys.entries()].map(([key, label]) => row(label, (c) => decimal(-(c.operating.find((l) => l.key === key)?.cents ?? 0)))),
    row("Operating expenses", (c) => decimal(-c.operatingTotalCents)),
    row("Payment processing fees", (c) => decimal(-c.processingFeesCents)),
    row("Estimated operating profit", (c) => decimal(c.estimatedProfitCents)),
    row("Profit margin", (c) => percentFromBp(c.marginBp)),
    row("Equipment purchases (not depreciated)", (c) => decimal(c.equipmentCents)),
    row("Tax paid on purchases marked recoverable", (c) => decimal(c.taxPaidOnPurchasesCents)),
  ];
  return rowsToCsv(headers, rows);
}

export function paymentsCsv(rows: readonly QuickbooksRow[], currency: string): string {
  const headers = ["Date", "Type", "Amount", "Service", "Method", "Reference", "Currency"];
  return rowsToCsv(headers, rows.map((r) => ({
    Date: r.localDate,
    Type: r.type,
    Amount: decimal(r.cents),
    Service: r.serviceName ?? "",
    Method: r.method,
    Reference: r.reference ?? "",
    Currency: currency.toUpperCase(),
  })));
}

export function taxSummaryCsv(pnl: ProfitAndLoss, taxLabel: string): string {
  const t = pnl.total;
  const rows = [
    { Item: `${taxLabel} collected on treatments`, Amount: t.taxCollectedCents === null ? "not available in Hone yet" : decimal(t.taxCollectedCents) },
    { Item: `${taxLabel} paid on purchases marked recoverable (business share)`, Amount: decimal(t.taxPaidOnPurchasesCents) },
    { Item: "Estimated difference (collected minus paid)", Amount: t.taxCollectedCents === null ? "" : decimal(t.taxCollectedCents - t.taxPaidOnPurchasesCents) },
    { Item: "Note", Amount: "Estimate for your accountant. Whether purchase tax can be claimed depends on registration and eligibility. Hone does not file returns." },
  ];
  return rowsToCsv(["Item", "Amount"], rows);
}

export function buildAccountantExport(input: AccountantExportInput): ExportFile[] {
  const inPeriod = input.expenses.filter((e) => e.incurredOn >= input.fromLocal && e.incurredOn <= input.toLocal);
  const t = input.pnl.total;
  const summary = rowsToCsv(["Item", "Amount"], [
    { Item: "Studio", Amount: input.studioName },
    { Item: "Period", Amount: `${input.fromLocal} to ${input.toLocal}` },
    { Item: "Currency", Amount: input.currency.toUpperCase() },
    { Item: "Basis", Amount: "Cash: revenue when collected, expenses on the receipt date" },
    { Item: "Collected for treatments (before refunds)", Amount: decimal(t.grossCollectedCents) },
    { Item: "Refunds", Amount: decimal(t.refundsCents) },
    { Item: "Net revenue", Amount: decimal(t.netRevenueCents) },
    { Item: "Revenue includes sales tax", Amount: t.revenueIncludesTax ? "Yes, tax is not separated yet" : "No" },
    { Item: "Operating expenses", Amount: decimal(t.operatingTotalCents) },
    { Item: "Payment processing fees", Amount: decimal(t.processingFeesCents) },
    { Item: "Estimated operating profit", Amount: decimal(t.estimatedProfitCents) },
    { Item: "Equipment purchases (not depreciated)", Amount: decimal(t.equipmentCents) },
  ]);
  const files: ExportFile[] = [
    { name: "README.txt", text: [
      `Export for accountant: ${input.studioName}, ${input.fromLocal} to ${input.toLocal}.`,
      "Made by Hone. Amounts are in " + input.currency.toUpperCase() + ".",
      "summary.csv: the period's totals. profit-and-loss.csv: month by month.",
      "expenses.csv: every expense, with the receipt file name where one was kept (receipts/).",
      "payments.csv: every treatment payment and refund, matching Hone Statements. Client names are left out.",
      "tax-summary.csv: tax collected and tax paid on purchases, as recorded. Estimates only.",
      "outstanding.csv: balances still owed at export time, by visit date and age, without client names.",
      "",
    ].join("\r\n") },
    { name: "summary.csv", text: summary },
    { name: "profit-and-loss.csv", text: profitAndLossCsv(input.pnl) },
    { name: "expenses.csv", text: expenseLedgerCsv(inPeriod, input.receiptFileName) },
    { name: "tax-summary.csv", text: taxSummaryCsv(input.pnl, input.taxLabel) },
  ];
  if (input.payments) files.push({ name: "payments.csv", text: paymentsCsv(input.payments, input.currency) });
  if (input.outstanding) {
    files.push({ name: "outstanding.csv", text: rowsToCsv(["Visit date", "Balance", "Days outstanding"], input.outstanding.map((o) => ({ "Visit date": o.visitDate, Balance: decimal(o.balanceCents), "Days outstanding": String(o.ageDays) }))) });
  }
  return files;
}
