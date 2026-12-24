import { hasPlatformFees, PLATFORM_FEE_COLUMNS, platformFeeCells, type QuickbooksRow } from "@/lib/finance/quickbooks-export";
import { PART_PAID_LABEL, type PartPaid } from "@/lib/billing/part-paid";
import { rowsToCsv } from "@/lib/csv";

import { addDays } from "@/lib/booking/tz";

import { categoryFor, DEFAULT_EXPENSE_CATEGORIES, KIND_LABEL, PAYMENT_METHODS, type CategorySet } from "./categories";
import { expenseParts, isLive, type PracticeExpense } from "./expense";
import type { ExternalIncome } from "./income";
import { columnLabel, decimal, percentFromBp } from "./format";
import { BOTTOM_LINE_LABEL, type PnlColumn, type ProfitAndLoss } from "./profit-and-loss";
import { countsPart, FEE_ROW_TITLE, FEE_TAX_LABEL, feeProblems, HONE_FEE_LABEL, NET_AFTER_FEES_LABEL, RECORDED_FEE_LABEL, STRIPE_FEE_LABEL, type PeriodFees, type StripeFeeBook } from "./stripe-fees";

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
  stripeFees?: { readonly book: StripeFeeBook; readonly todayLocal: string } | null;
};

export type ExportFile = { name: string; text: string };

const METHOD = new Map(PAYMENT_METHODS.map((m) => [m.key, m.label] as const));

// Constraint: a split receipt is one row per part, and the parts add back to the receipt.
export function expenseLedgerCsv(expenses: readonly PracticeExpense[], receiptFileName: (e: PracticeExpense) => string | null, set: CategorySet = DEFAULT_EXPENSE_CATEGORIES, stripeFees?: StripeFeeBook | null): string {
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
        "Cost in profit and loss": p.kind === "deposit" || !countsPart(e, p, stripeFees) ? "0.00" : decimal(p.costCents),
        "Recoverable tax (business share)": countsPart(e, p, stripeFees) ? decimal(p.recoverableTaxCents) : "0.00",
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

export function paymentFeesCsv(book: StripeFeeBook, start: string, end: string): string {
  return rowsToCsv(["Date", "Type", "Stripe fee", "Hone transaction fee", "Tax on fee", "Currency", "Stripe record"], book.rows
    .filter((r) => r.date >= start && r.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    .map((r) => ({ Date: r.date, Type: FEE_ROW_TITLE[r.kind], "Stripe fee": decimal(r.stripeCents), "Hone transaction fee": decimal(r.honeCents), "Tax on fee": decimal(r.taxCents), Currency: r.currency, "Stripe record": r.id })));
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
  const fees = pnl.total.paymentFees;
  const fromStripe = (c: PnlColumn, pick: (f: PeriodFees) => number) => (c.paymentFees ? decimal(-pick(c.paymentFees)) : "not used");
  const rows = [
    row("Collected for treatments (before refunds)", (c) => decimal(c.grossCollectedCents)),
    row("Refunds", (c) => decimal(-c.refundsCents)),
    row("Income recorded outside Hone", (c) => decimal(c.externalIncomeCents)),
    row("Sales tax collected (recorded in Hone)", (c) => (c.taxCollectedCents === null ? "not recorded" : decimal(-c.taxCollectedCents))),
    row(pnl.total.bottomLineKind === "estimated_operating_profit" ? "Net revenue" : "Net revenue, including any sales tax", (c) => decimal(c.netRevenueCents)),
    ...(fees ? [
      row(STRIPE_FEE_LABEL, (c) => fromStripe(c, (f) => f.stripeCents)),
      ...(fees.honeCount > 0 ? [row(HONE_FEE_LABEL, (c) => fromStripe(c, (f) => f.honeCents))] : []),
      row(FEE_TAX_LABEL, (c) => fromStripe(c, (f) => f.taxCents)),
      row(RECORDED_FEE_LABEL, (c) => decimal(-c.recordedFeesCents)),
      row(NET_AFTER_FEES_LABEL, (c) => decimal(c.netAfterFeesCents)),
    ] : []),
    ...[...lineKeys.entries()].map(([key, label]) => row(label, (c) => decimal(-(c.operating.find((l) => l.key === key)?.cents ?? 0)))),
    row("Operating expenses", (c) => decimal(-c.operatingTotalCents)),
    ...(fees ? [] : [row(pnl.total.feeLabel ?? "Payment processing fees", (c) => decimal(-c.processingFeesCents))]),
    row(BOTTOM_LINE_LABEL[pnl.total.bottomLineKind], (c) => (c.bottomLineKind === pnl.total.bottomLineKind ? decimal(c.bottomLineCents) : `${decimal(c.bottomLineCents)} (${BOTTOM_LINE_LABEL[c.bottomLineKind]})`)),
    row("Margin", (c) => percentFromBp(c.marginBp)),
    row("Equipment purchases (not depreciated)", (c) => decimal(c.equipmentCents)),
    row("Tax paid on purchases marked recoverable", (c) => decimal(c.taxPaidOnPurchasesCents)),
    row("Refundable deposits paid (not an expense)", (c) => decimal(c.depositsCents)),
  ];
  return rowsToCsv(headers, rows);
}

export function paymentsCsv(rows: readonly QuickbooksRow[], currency: string): string {
  const withFees = hasPlatformFees(rows);
  const headers = ["Date", "Type", "Amount", "Service", "Method", "Reference", "Currency", ...(withFees ? PLATFORM_FEE_COLUMNS : [])];
  return rowsToCsv(headers, rows.map((r) => ({
    Date: r.localDate,
    Type: r.type,
    Amount: decimal(r.cents),
    Service: r.serviceName ?? "",
    Method: r.method,
    Reference: r.reference ?? "",
    Currency: currency.toUpperCase(),
    ...(withFees ? Object.fromEntries(platformFeeCells(r).map((cell, i) => [PLATFORM_FEE_COLUMNS[i], cell])) : {}),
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
  const fees = t.paymentFees;
  const book = fees && input.stripeFees ? input.stripeFees.book : null;
  if (input.stripeFees) problems.push(...feeProblems(input.stripeFees.book, fees, input.pnl.period, input.stripeFees.todayLocal));
  if (problems.length > 0) return { ok: false, problems };

  const bottom = BOTTOM_LINE_LABEL[t.bottomLineKind];
  // Constraint: from Books' first month the Hone fee is in the totals; only earlier payments are apart.
  const apart = book?.from ? input.payments.filter((r) => r.localDate < book.from!) : input.payments;
  const apartDates = book?.from && book.from > start ? ` from ${start} to ${addDays(book.from, -1)}` : "";
  const platformFeeKeptCents = apart.reduce((n, r) => n + (r.platformFee ? r.platformFee.cents - (r.platformFee.returnedCents ?? 0) : 0), 0);
  const feeReturnsUnknown = apart.filter((r) => r.platformFee && r.platformFee.returnedCents === null).length;
  const withFees = hasPlatformFees(apart);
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
    ...(fees ? [
      { Item: STRIPE_FEE_LABEL, Amount: decimal(fees.stripeCents) },
      ...(fees.honeCount > 0 ? [{ Item: HONE_FEE_LABEL, Amount: decimal(fees.honeCents) }] : []),
      { Item: FEE_TAX_LABEL, Amount: decimal(fees.taxCents) },
      { Item: RECORDED_FEE_LABEL, Amount: decimal(t.recordedFeesCents) },
      { Item: NET_AFTER_FEES_LABEL, Amount: decimal(t.netAfterFeesCents) },
    ] : []),
    { Item: "Operating expenses", Amount: decimal(t.operatingTotalCents) },
    ...(fees ? [] : [{ Item: t.feeLabel ?? "Payment processing fees", Amount: decimal(t.processingFeesCents) }]),
    { Item: bottom, Amount: decimal(t.bottomLineCents) },
    { Item: "Equipment purchases (not depreciated)", Amount: decimal(t.equipmentCents) },
    { Item: "Refundable deposits paid (not an expense)", Amount: decimal(t.depositsCents) },
    ...(withFees ? [{ Item: `Hone transaction fee on card payments${apartDates}, less what Hone returned (not taken off above)`, Amount: feeReturnsUnknown > 0 ? "not known for every payment" : decimal(platformFeeKeptCents) }] : []),
  ]);
  const checks = rowsToCsv(["Part", "Status", "Detail"], [
    { Part: "Revenue", Status: "Included", Detail: `Exact dates ${start} to ${end}` },
    { Part: "Payments", Status: "Included", Detail: `${input.payments.length} rows; totals match revenue` },
    ...(withFees ? [{ Part: `Hone transaction fee${apartDates}`, Status: "Listed", Detail: `${feeReturnsUnknown > 0 ? `What Hone returned is not known yet for ${feeReturnsUnknown} payment${feeReturnsUnknown === 1 ? "" : "s"}: that cell is blank and there is no total. ` : ""}Per payment in payments.csv. The returned column covers refunds and lost payment disputes; the disputed money itself is not taken off. Not taken off any total: it lowers profit only once it is recorded as an expense.${fees ? "" : " Stripe's own processing fees are not in this export."}` }] : []),
    { Part: "Expenses", Status: "Included", Detail: `${inPeriod.filter(isLive).length} expenses` },
    ...(fees && book ? [
      { Part: "Payment fees", Status: "Included", Detail: `From Stripe's own records from ${book.from} on, dated by the visit. Before that date, only costs the owner recorded.` },
      ...(fees.disputedCents !== 0 ? [{ Part: "Card disputes", Status: "Not taken off", Detail: `${decimal(fees.disputedCents)} held or lost in disputes. Only the dispute fees are in the totals.` }] : []),
      ...(fees.unmatchedCents !== 0 ? [{ Part: "Other Stripe charges", Status: "Not added", Detail: `${decimal(fees.unmatchedCents)} on this Stripe account that Hone can't match to a visit` }] : []),
      ...fees.otherCurrency.map((x) => ({ Part: `Fees in ${x.currency}`, Status: "Not added", Detail: `${decimal(x.cents)} ${x.currency}; nothing is converted` })),
    ] : []),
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
      ...(book ? ["payment-fees.csv: each fee as Stripe recorded it, dated by the visit it belongs to."] : []),
      ...(fees && fees.honeCount > 0 ? [`If payments.csv also shows the Hone transaction fee, ${apartDates ? `from ${book?.from} on ` : ""}it is the same money. Count it once.`] : []),
      "tax-summary.csv: tax collected as recorded on payments, and tax paid on purchases. No tax is estimated.",
      input.outstanding.status === "included" ? "outstanding.csv: balances still owed when this export was made, for every period, without client names. A balance includes the tax recorded with the visit, shown beside it. A visit with no recorded fee uses the studio's price that day, before any tax." : `Outstanding balances are not included: ${input.outstanding.reason}`,
      "",
    ].join("\r\n") },
    { name: "export-checks.csv", text: checks },
    { name: "summary.csv", text: summary },
    { name: "profit-and-loss.csv", text: profitAndLossCsv(input.pnl) },
    { name: "expenses.csv", text: expenseLedgerCsv(inPeriod, (e) => input.receiptFiles.get(e.id) ?? null, input.categories, book) },
    { name: "payments.csv", text: paymentsCsv(input.payments, input.currency) },
    ...(book ? [{ name: "payment-fees.csv", text: paymentFeesCsv(book, start, end) }] : []),
    { name: "income-outside-hone.csv", text: externalIncomeCsv(input.income ?? [], start, end, input.currency, input.categories) },
    { name: "tax-summary.csv", text: taxSummaryCsv(input.pnl, input.taxLabel) },
  ];
  if (input.outstanding.status === "included") {
    files.push({ name: "outstanding.csv", text: rowsToCsv(["Visit date", "Balance", "Currency", "Days outstanding", "Based on", "Service before tax", "Recorded tax", "Already settled", "Total", "Paid", "Status"], input.outstanding.rows.map((o) => ({ "Visit date": o.visitDate, Balance: decimal(o.balanceCents), Currency: o.currency.toUpperCase(), "Days outstanding": String(o.ageDays), "Based on": o.atCurrentPrice ? "Price on the export date" : "Recorded fee", "Service before tax": optionalDecimal(o.serviceCents), "Recorded tax": optionalDecimal(o.taxCents), "Already settled": optionalDecimal(o.settledCents), Total: optionalDecimal(o.totalCents), Paid: optionalDecimal(o.partPaid ? o.partPaid.paidCents : o.totalCents === o.balanceCents ? 0 : undefined), Status: o.partPaid ? PART_PAID_LABEL : "Not paid" }))) });
  }
  return { ok: true, files };
}
