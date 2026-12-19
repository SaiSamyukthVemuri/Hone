import type { QuickbooksRow } from "@/lib/finance/quickbooks-export";
import { rowsToCsv } from "@/lib/csv";

import { categoryFor, PAYMENT_METHODS } from "./categories";
import { expenseCostCents, expenseKind, isLive, recoverableTaxCents, type PracticeExpense } from "./expense";
import { columnLabel, decimal, percentFromBp } from "./format";
import { BOTTOM_LINE_LABEL, type ProfitAndLoss } from "./profit-and-loss";

export type OutstandingPart =
  | { readonly status: "included"; readonly rows: ReadonlyArray<{ visitDate: string; balanceCents: number; ageDays: number }> }
  | { readonly status: "not_available"; readonly reason: string };

export type AccountantExportInput = {
  studioName: string;
  currency: string;
  taxLabel: string;
  pnl: ProfitAndLoss;
  expenses: readonly PracticeExpense[];
  payments: readonly QuickbooksRow[];
  receiptFiles: ReadonlyMap<string, string>;
  outstanding: OutstandingPart;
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
  const headers = ["Line", ...pnl.columns.map((c) => columnLabel(c)), "Total"];
  const lineKeys = new Map<string, string>();
  for (const c of [...pnl.columns, pnl.total]) for (const l of c.operating) lineKeys.set(l.key, l.label);
  type Col = (typeof pnl.columns)[number];
  const row = (label: string, pick: (c: Col) => string) => {
    const r: Record<string, string> = { Line: label };
    pnl.columns.forEach((c, i) => { r[headers[i + 1] as string] = pick(c); });
    r.Total = pick(pnl.total);
    return r;
  };
  const rows = [
    row("Collected for treatments (before refunds)", (c) => decimal(c.grossCollectedCents)),
    row("Refunds", (c) => decimal(-c.refundsCents)),
    row("Sales tax collected (recorded in Hone)", (c) => (c.taxCollectedCents === null ? "not recorded" : decimal(-c.taxCollectedCents))),
    row(pnl.total.bottomLineKind === "estimated_operating_profit" ? "Net revenue" : "Net revenue, including any sales tax", (c) => decimal(c.netRevenueCents)),
    ...[...lineKeys.entries()].map(([key, label]) => row(label, (c) => decimal(-(c.operating.find((l) => l.key === key)?.cents ?? 0)))),
    row("Operating expenses", (c) => decimal(-c.operatingTotalCents)),
    row("Payment processing fees", (c) => decimal(-c.processingFeesCents)),
    row(BOTTOM_LINE_LABEL[pnl.total.bottomLineKind], (c) => (c.bottomLineKind === pnl.total.bottomLineKind ? decimal(c.bottomLineCents) : `${decimal(c.bottomLineCents)} (${BOTTOM_LINE_LABEL[c.bottomLineKind]})`)),
    row("Margin", (c) => percentFromBp(c.marginBp)),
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
    { Item: `${taxLabel} collected on treatments`, Amount: t.taxCollectedCents === null ? "not recorded in Hone for every payment in this period" : decimal(t.taxCollectedCents) },
    { Item: `${taxLabel} paid on purchases marked recoverable (business share)`, Amount: decimal(t.taxPaidOnPurchasesCents) },
    { Item: "Estimated difference (collected minus paid)", Amount: t.taxCollectedCents === null ? "not calculated" : decimal(t.taxCollectedCents - t.taxPaidOnPurchasesCents) },
    { Item: "Note", Amount: "Tax collected is only what Hone recorded on each payment. Nothing is estimated. Whether purchase tax can be claimed depends on registration and eligibility. Hone does not file returns." },
  ];
  return rowsToCsv(["Item", "Amount"], rows);
}

export type AccountantExport = { ok: true; files: ExportFile[] } | { ok: false; problems: string[] };

// Constraint: an export with any missing or unreconciled part is refused, never shipped short.
export function buildAccountantExport(input: AccountantExportInput): AccountantExport {
  const { start, end } = input.pnl.period;
  const inPeriod = input.expenses.filter((e) => e.incurredOn >= start && e.incurredOn <= end && e.currency.toUpperCase() === input.currency.toUpperCase());
  const t = input.pnl.total;
  const paid = input.payments.filter((r) => r.cents > 0).reduce((a, r) => a + r.cents, 0);
  const refunded = -input.payments.filter((r) => r.cents < 0).reduce((a, r) => a + r.cents, 0);
  const problems: string[] = [];
  if (paid !== t.grossCollectedCents || refunded !== t.refundsCents) {
    problems.push(`Payments (${decimal(paid)} in, ${decimal(refunded)} refunded) don't match the revenue for the period (${decimal(t.grossCollectedCents)} in, ${decimal(t.refundsCents)} refunded).`);
  }
  if (input.payments.some((r) => r.localDate < start || r.localDate > end)) problems.push("Some payments fall outside the period.");
  const needReceipts = inPeriod.filter((e) => isLive(e) && e.receiptId);
  const missingReceipts = needReceipts.filter((e) => !input.receiptFiles.has(e.id));
  if (missingReceipts.length > 0) problems.push(`${missingReceipts.length} receipt file${missingReceipts.length === 1 ? "" : "s"} couldn't be included.`);
  if (t.unresolvedPayments > 0) problems.push(`${t.unresolvedPayments} payment${t.unresolvedPayments === 1 ? " is" : "s are"} still settling. Export once ${t.unresolvedPayments === 1 ? "it settles" : "they settle"}.`);
  if (problems.length > 0) return { ok: false, problems };

  const bottom = BOTTOM_LINE_LABEL[t.bottomLineKind];
  const summary = rowsToCsv(["Item", "Amount"], [
    { Item: "Studio", Amount: input.studioName },
    { Item: "Period", Amount: `${start} to ${end}` },
    { Item: "Currency", Amount: input.currency.toUpperCase() },
    { Item: "Basis", Amount: "Treatment money is dated by the visit, matching Hone Statements. Expenses are dated by the receipt." },
    { Item: "Collected for treatments (before refunds)", Amount: decimal(t.grossCollectedCents) },
    { Item: "Refunds", Amount: decimal(t.refundsCents) },
    { Item: "Sales tax collected (recorded in Hone)", Amount: t.taxCollectedCents === null ? "not recorded for every payment" : decimal(t.taxCollectedCents) },
    { Item: t.bottomLineKind === "estimated_operating_profit" ? "Net revenue" : "Net revenue, including any sales tax", Amount: decimal(t.netRevenueCents) },
    { Item: "Operating expenses", Amount: decimal(t.operatingTotalCents) },
    { Item: "Payment processing fees", Amount: decimal(t.processingFeesCents) },
    { Item: bottom, Amount: decimal(t.bottomLineCents) },
    { Item: "Equipment purchases (not depreciated)", Amount: decimal(t.equipmentCents) },
  ]);
  const checks = rowsToCsv(["Part", "Status", "Detail"], [
    { Part: "Revenue", Status: "Included", Detail: `Exact dates ${start} to ${end}` },
    { Part: "Payments", Status: "Included", Detail: `${input.payments.length} rows; totals match revenue` },
    { Part: "Expenses", Status: "Included", Detail: `${inPeriod.filter(isLive).length} expenses` },
    { Part: "Receipts", Status: "Included", Detail: `${needReceipts.length} of ${needReceipts.length} files` },
    { Part: "Sales tax", Status: t.taxCollectedCents === null ? "Not separated" : "Included", Detail: t.taxCollectedCents === null ? "Revenue includes any tax collected; the bottom line is a tax-inclusive cash surplus" : "From tax recorded on each payment" },
    { Part: "Outstanding balances", Status: input.outstanding.status === "included" ? "Included" : "Not included", Detail: input.outstanding.status === "included" ? `${input.outstanding.rows.length} balances` : input.outstanding.reason },
  ]);
  const files: ExportFile[] = [
    { name: "README.txt", text: [
      `Export for accountant: ${input.studioName}, ${start} to ${end}.`,
      `Made by Hone. Amounts are in ${input.currency.toUpperCase()}.`,
      "export-checks.csv: what this export contains and what it leaves out, part by part.",
      "summary.csv: the period's totals. profit-and-loss.csv: month by month (partial months are labelled with their dates).",
      "expenses.csv: every expense, with the receipt file name where one was kept (receipts/).",
      "payments.csv: every treatment payment and refund, matching Hone Statements. Client names are left out.",
      "tax-summary.csv: tax collected as recorded on payments, and tax paid on purchases. No tax is estimated.",
      input.outstanding.status === "included" ? "outstanding.csv: balances still owed at export time, without client names." : `Outstanding balances are not included: ${input.outstanding.reason}`,
      "",
    ].join("\r\n") },
    { name: "export-checks.csv", text: checks },
    { name: "summary.csv", text: summary },
    { name: "profit-and-loss.csv", text: profitAndLossCsv(input.pnl) },
    { name: "expenses.csv", text: expenseLedgerCsv(inPeriod, (e) => input.receiptFiles.get(e.id) ?? null) },
    { name: "payments.csv", text: paymentsCsv(input.payments, input.currency) },
    { name: "tax-summary.csv", text: taxSummaryCsv(input.pnl, input.taxLabel) },
  ];
  if (input.outstanding.status === "included") {
    files.push({ name: "outstanding.csv", text: rowsToCsv(["Visit date", "Balance", "Days outstanding"], input.outstanding.rows.map((o) => ({ "Visit date": o.visitDate, Balance: decimal(o.balanceCents), "Days outstanding": String(o.ageDays) }))) });
  }
  return { ok: true, files };
}
