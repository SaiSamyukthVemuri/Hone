import type { QuickbooksRow } from "@/lib/finance/quickbooks-export";
import { PART_PAID_LABEL, type PartPaid } from "@/lib/billing/part-paid";
import { rowsToCsv } from "@/lib/csv";

import { categoryFor, DEFAULT_EXPENSE_CATEGORIES, KIND_LABEL, PAYMENT_METHODS, type CategorySet } from "./categories";
import { expenseParts, isLive, type PracticeExpense } from "./expense";
import type { ExternalIncome } from "./income";
import { columnLabel, decimal, percentFromBp } from "./format";
import { BOTTOM_LINE_LABEL, type ProfitAndLoss } from "./profit-and-loss";

export type OutstandingPart =
  | { readonly status: "included"; readonly rows: ReadonlyArray<{ visitDate: string; balanceCents: number; currency: string; ageDays: number; atCurrentPrice: boolean; serviceCents?: number; taxCents?: number; settledCents?: number; totalCents?: number; partPaid?: PartPaid | null }>; readonly unverifiedVisits: number }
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
  categories?: CategorySet;
  income?: readonly ExternalIncome[];
};

export type ExportFile = { name: string; text: string };

const METHOD = new Map(PAYMENT_METHODS.map((m) => [m.key, m.label] as const));

// Constraint: a split receipt is one row per part, and the parts add back to the receipt.
export function expenseLedgerCsv(expenses: readonly PracticeExpense[], receiptFileName: (e: PracticeExpense) => string | null, set: CategorySet = DEFAULT_EXPENSE_CATEGORIES): string {
  const headers = ["Date", "Vendor", "Description", "Category", "Type", "Part", "Total paid", "Tax on receipt", "Tax marked recoverable", "Business use %", "Cost in profit and loss", "Recoverable tax (business share)", "Paid with", "Currency", "Receipt file", "Receipt reference", "Notes"];
  const rows = expenses
    .filter(isLive)
    .slice()
    .sort((a, b) => a.incurredOn.localeCompare(b.incurredOn) || a.id.localeCompare(b.id))
    .flatMap((e) => {
      const parts = expenseParts(e, set);
      return parts.map((p, i) => ({
        Date: e.incurredOn,
        Vendor: e.vendor ?? "",
        Description: e.description ?? "",
        Category: categoryFor(p.categoryKey, set).label,
        Type: KIND_LABEL[p.kind],
        Part: parts.length > 1 ? `${i + 1} of ${parts.length}` : "",
        "Total paid": i === 0 ? decimal(e.totalCents) : "",
        "Tax on receipt": i === 0 ? decimal(e.taxCents) : "",
        "Tax marked recoverable": e.taxRecoverable ? "Yes" : "No",
        "Business use %": String(e.businessUsePercent),
        "Cost in profit and loss": p.kind === "deposit" ? "0.00" : decimal(p.costCents),
        "Recoverable tax (business share)": decimal(p.recoverableTaxCents),
        "Paid with": METHOD.get(e.paymentMethod) ?? e.paymentMethod,
        Currency: e.currency,
        "Receipt file": receiptFileName(e) ?? "",
        "Receipt reference": e.receiptReference ?? "",
        Notes: e.notes ?? "",
      }));
    });
  return rowsToCsv(headers, rows);
}

export function externalIncomeCsv(income: readonly ExternalIncome[], start: string, end: string, currency: string, categories?: CategorySet): string {
  return rowsToCsv(["Date", "Category", "Amount", "Tax included", "Description", "Currency"], income
    .filter((x) => x.voidedAt === null && x.receivedOn >= start && x.receivedOn <= end && x.currency.toUpperCase() === currency.toUpperCase())
    .sort((a, b) => a.receivedOn.localeCompare(b.receivedOn))
    .map((x) => ({ Date: x.receivedOn, Category: categoryFor(x.categoryKey, categories).label, Amount: decimal(x.amountCents), "Tax included": decimal(x.taxCents), Description: x.description ?? "", Currency: x.currency })));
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
    row("Income recorded outside Hone", (c) => decimal(c.externalIncomeCents)),
    row("Sales tax collected (recorded in Hone)", (c) => (c.taxCollectedCents === null ? "not recorded" : decimal(-c.taxCollectedCents))),
    row(pnl.total.bottomLineKind === "estimated_operating_profit" ? "Net revenue" : "Net revenue, including any sales tax", (c) => decimal(c.netRevenueCents)),
    ...[...lineKeys.entries()].map(([key, label]) => row(label, (c) => decimal(-(c.operating.find((l) => l.key === key)?.cents ?? 0)))),
    row("Operating expenses", (c) => decimal(-c.operatingTotalCents)),
    row(pnl.total.feeLabel ?? "Payment processing fees", (c) => decimal(-c.processingFeesCents)),
    row(BOTTOM_LINE_LABEL[pnl.total.bottomLineKind], (c) => (c.bottomLineKind === pnl.total.bottomLineKind ? decimal(c.bottomLineCents) : `${decimal(c.bottomLineCents)} (${BOTTOM_LINE_LABEL[c.bottomLineKind]})`)),
    row("Margin", (c) => percentFromBp(c.marginBp)),
    row("Equipment purchases (not depreciated)", (c) => decimal(c.equipmentCents)),
    row("Tax paid on purchases marked recoverable", (c) => decimal(c.taxPaidOnPurchasesCents)),
    row("Refundable deposits paid (not an expense)", (c) => decimal(c.depositsCents)),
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
    { Item: `${taxLabel} collected on treatments and other income`, Amount: t.taxCollectedCents === null ? "not recorded in Hone for every payment in this period" : decimal(t.taxCollectedCents) },
    { Item: `${taxLabel} paid on purchases marked recoverable (business share)`, Amount: decimal(t.taxPaidOnPurchasesCents) },
    { Item: "Estimated difference (collected minus paid)", Amount: t.taxCollectedCents === null ? "not calculated" : decimal(t.taxCollectedCents - t.taxPaidOnPurchasesCents) },
    { Item: "Note", Amount: "Tax collected is only what Hone recorded on each payment. Nothing is estimated. Whether purchase tax can be claimed depends on registration and eligibility. Hone does not file returns." },
  ];
  return rowsToCsv(["Item", "Amount"], rows);
}

const optionalDecimal = (cents: number | undefined) => (cents === undefined ? "" : decimal(cents));

function outstandingDetail(balances: number, unverified: number): string {
  const counted = `${balances} ${balances === 1 ? "balance" : "balances"}`;
  return unverified === 0 ? counted : `${counted}; ${unverified} finished ${unverified === 1 ? "visit" : "visits"} left out because the amount owed isn't confirmed`;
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
    { Item: "Income recorded outside Hone", Amount: decimal(t.externalIncomeCents) },
    { Item: "Sales tax collected (recorded in Hone)", Amount: t.taxCollectedCents === null ? "not recorded for every payment" : decimal(t.taxCollectedCents) },
    { Item: t.bottomLineKind === "estimated_operating_profit" ? "Net revenue" : "Net revenue, including any sales tax", Amount: decimal(t.netRevenueCents) },
    { Item: "Operating expenses", Amount: decimal(t.operatingTotalCents) },
    { Item: t.feeLabel ?? "Payment processing fees", Amount: decimal(t.processingFeesCents) },
    { Item: bottom, Amount: decimal(t.bottomLineCents) },
    { Item: "Equipment purchases (not depreciated)", Amount: decimal(t.equipmentCents) },
    { Item: "Refundable deposits paid (not an expense)", Amount: decimal(t.depositsCents) },
  ]);
  const checks = rowsToCsv(["Part", "Status", "Detail"], [
    { Part: "Revenue", Status: "Included", Detail: `Exact dates ${start} to ${end}` },
    { Part: "Payments", Status: "Included", Detail: `${input.payments.length} rows; totals match revenue` },
    { Part: "Expenses", Status: "Included", Detail: `${inPeriod.filter(isLive).length} expenses` },
    { Part: "Income outside Hone", Status: "Included", Detail: "Entered or imported by the owner, kept apart from Hone Statements" },
    { Part: "Receipts", Status: "Included", Detail: `${needReceipts.length} of ${needReceipts.length} files` },
    { Part: "Sales tax", Status: t.taxCollectedCents === null ? "Not separated" : "Included", Detail: t.taxCollectedCents === null ? "Revenue includes any tax collected; the bottom line is a tax-inclusive cash surplus" : "From tax recorded on each payment" },
    { Part: "Outstanding balances", Status: input.outstanding.status === "included" ? "Included" : "Not included", Detail: input.outstanding.status === "included" ? outstandingDetail(input.outstanding.rows.length, input.outstanding.unverifiedVisits) : input.outstanding.reason },
  ]);
  const files: ExportFile[] = [
    { name: "README.txt", text: [
      `Export for accountant: ${input.studioName}, ${start} to ${end}.`,
      `Made by Hone. Amounts are in ${input.currency.toUpperCase()}.`,
      "export-checks.csv: what this export contains and what it leaves out, part by part.",
      "summary.csv: the period's totals. profit-and-loss.csv: month by month (partial months are labelled with their dates).",
      "expenses.csv: every expense, with the receipt file name where one was kept (receipts/).",
      "payments.csv: every treatment payment and refund, matching Hone Statements. Client names are left out.",
      "income-outside-hone.csv: income the owner recorded that didn't go through Hone, such as retail sales.",
      "tax-summary.csv: tax collected as recorded on payments, and tax paid on purchases. No tax is estimated.",
      input.outstanding.status === "included" ? "outstanding.csv: balances still owed when this export was made, for every period, without client names. A balance includes the tax recorded with the visit, shown beside it. A visit with no recorded fee uses the studio's price that day, before any tax." : `Outstanding balances are not included: ${input.outstanding.reason}`,
      "",
    ].join("\r\n") },
    { name: "export-checks.csv", text: checks },
    { name: "summary.csv", text: summary },
    { name: "profit-and-loss.csv", text: profitAndLossCsv(input.pnl) },
    { name: "expenses.csv", text: expenseLedgerCsv(inPeriod, (e) => input.receiptFiles.get(e.id) ?? null, input.categories) },
    { name: "payments.csv", text: paymentsCsv(input.payments, input.currency) },
    { name: "income-outside-hone.csv", text: externalIncomeCsv(input.income ?? [], start, end, input.currency, input.categories) },
    { name: "tax-summary.csv", text: taxSummaryCsv(input.pnl, input.taxLabel) },
  ];
  if (input.outstanding.status === "included") {
    files.push({ name: "outstanding.csv", text: rowsToCsv(["Visit date", "Balance", "Currency", "Days outstanding", "Based on", "Service before tax", "Recorded tax", "Already settled", "Total", "Paid", "Status"], input.outstanding.rows.map((o) => ({ "Visit date": o.visitDate, Balance: decimal(o.balanceCents), Currency: o.currency.toUpperCase(), "Days outstanding": String(o.ageDays), "Based on": o.atCurrentPrice ? "Price on the export date" : "Recorded fee", "Service before tax": optionalDecimal(o.serviceCents), "Recorded tax": optionalDecimal(o.taxCents), "Already settled": optionalDecimal(o.settledCents), Total: optionalDecimal(o.totalCents), Paid: optionalDecimal(o.partPaid ? o.partPaid.paidCents : o.totalCents === o.balanceCents ? 0 : undefined), Status: o.partPaid ? PART_PAID_LABEL : "Not paid" }))) });
  }
  return { ok: true, files };
}
