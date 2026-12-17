import { statementCsvLine } from "@/lib/finance/statement-csv";
import { QuickbooksReconciliationError, decimal, quickbooksDate, type QuickbooksDateFormat, type QuickbooksRange } from "@/lib/finance/quickbooks-export";

export const SALES_TAX_COLUMNS = ["Date", "Type", "Client", "Service", "Tax", "Tax rate", "Net", "Tax amount", "Gross", "Reference", "Currency"] as const;

export type SaleKind = "visit_bill" | "settlement" | "charge_attempt";

export type SalesTaxInput = {
  lines: ReadonlyArray<{
    saleKind: SaleKind;
    saleId: string;
    appointmentId: string;
    inForce: boolean;
    label: string;
    rateMilliPct: number;
    taxDate: string;
    taxableCents: number;
    taxCents: number;
    reference: string | null;
  }>;
  refunds: ReadonlyArray<{
    appointmentId: string;
    attemptId: string | null;
    localDate: string;
    amountCents: number;
    reversedTaxCents: number;
    reference: string | null;
  }>;
  visits: ReadonlyMap<string, { clientName: string; serviceName: string | null }>;
  range: Pick<QuickbooksRange, "startLocal" | "endLocalInclusive">;
};

export type SalesTaxRow = {
  localDate: string;
  type: "Sale" | "Refund";
  clientName: string;
  serviceName: string | null;
  label: string;
  rateMilliPct: number;
  netCents: number;
  taxCents: number;
  grossCents: number;
  reference: string | null;
};

export function formatTaxRate(rateMilliPct: number): string {
  const whole = Math.trunc(rateMilliPct / 1000);
  const frac = String(rateMilliPct % 1000).padStart(3, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}%` : `${whole}%`;
}

export function salesTaxRows(input: SalesTaxInput): SalesTaxRow[] {
  const inRange = (d: string) => d >= input.range.startLocal && d <= input.range.endLocalInclusive;
  const visit = (appointmentId: string) => {
    const v = input.visits.get(appointmentId);
    if (!v) throw new QuickbooksReconciliationError("sale without visit details");
    return v;
  };
  const live = input.lines.filter((l) => l.inForce);
  const rows: Array<{ r: SalesTaxRow; i: number }> = [];
  for (const l of live) {
    if (!inRange(l.taxDate)) continue;
    const v = visit(l.appointmentId);
    rows.push({ i: rows.length, r: { localDate: l.taxDate, type: "Sale", clientName: v.clientName, serviceName: v.serviceName, label: l.label, rateMilliPct: l.rateMilliPct,
      netCents: l.taxableCents, taxCents: l.taxCents, grossCents: l.taxableCents + l.taxCents, reference: l.reference } });
  }
  for (const f of input.refunds) {
    if (!inRange(f.localDate)) continue;
    const sale = (f.attemptId ? live.find((l) => l.saleKind === "charge_attempt" && l.saleId === f.attemptId) : undefined)
      ?? live.find((l) => l.saleKind === "visit_bill" && l.appointmentId === f.appointmentId);
    if (!sale) throw new QuickbooksReconciliationError("a refund reversed tax with no recorded sale");
    const v = visit(f.appointmentId);
    rows.push({ i: rows.length, r: { localDate: f.localDate, type: "Refund", clientName: v.clientName, serviceName: v.serviceName, label: sale.label, rateMilliPct: sale.rateMilliPct,
      netCents: -(f.amountCents - f.reversedTaxCents), taxCents: -f.reversedTaxCents, grossCents: -f.amountCents, reference: f.reference } });
  }
  return rows
    .sort((a, b) => a.r.localDate.localeCompare(b.r.localDate) || (a.r.type === b.r.type ? 0 : a.r.type === "Sale" ? -1 : 1) || a.i - b.i)
    .map(({ r }) => r);
}

const MONEY_AT: ReadonlySet<number> = new Set(["Net", "Tax amount", "Gross"].map((c) => SALES_TAX_COLUMNS.indexOf(c as (typeof SALES_TAX_COLUMNS)[number])));

export function salesTaxCsv(rows: readonly SalesTaxRow[], currency: string, dateFormat: QuickbooksDateFormat): string {
  const cur = currency.toUpperCase();
  const lines = [statementCsvLine([...SALES_TAX_COLUMNS])];
  for (const r of rows) {
    lines.push(statementCsvLine([quickbooksDate(r.localDate, dateFormat), r.type, r.clientName, r.serviceName ?? "", r.label, formatTaxRate(r.rateMilliPct),
      decimal(r.netCents), decimal(r.taxCents), decimal(r.grossCents), r.reference ?? "", cur], MONEY_AT));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function salesTaxCsvFileName(range: QuickbooksRange): string {
  return `quickbooks-sales-tax-${range.startLocal}-to-${range.endLocalInclusive}.csv`;
}
