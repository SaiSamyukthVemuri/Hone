import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";
import { addDays, localDateString } from "@/lib/booking/tz";
import { statementCsvLine } from "@/lib/finance/statement-csv";
import type { MoneyVia, Statement, StatementBucket, StatementKind, StatementMoneyLine } from "@/lib/finance/statement";
import { STATEMENT_MAX_SANE_MONTH, STATEMENT_MIN_MONTH } from "@/lib/finance/statement-period";

export const QUICKBOOKS_COLUMNS = ["Date", "Description", "Amount", "Client", "Service", "Method", "Stripe fee", "Reference", "Currency"] as const;

export const QUICKBOOKS_MAX_DAYS = 366;

export type QuickbooksRange = { startLocal: string; endLocalInclusive: string; endLocalExclusive: string };

export type QuickbooksDateBasis = "visit" | "transaction";

export function parseQuickbooksDateBasis(value: string | undefined | null): QuickbooksDateBasis | null {
  if (value === undefined || value === null || value === "visit") return "visit";
  return value === "transaction" ? "transaction" : null;
}

export type QuickbooksRowsOptions = { dateBasis: "transaction"; timezone: string; range?: Pick<QuickbooksRange, "startLocal" | "endLocalInclusive"> };

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isCalendarDate(v: string): boolean {
  const m = ISO_DATE.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function parseQuickbooksRange(from: string | string[] | undefined, to: string | string[] | undefined): { ok: true; range: QuickbooksRange } | { ok: false } {
  if (typeof from !== "string" || typeof to !== "string") return { ok: false };
  if (!isCalendarDate(from) || !isCalendarDate(to)) return { ok: false };
  if (from > to) return { ok: false };
  if (from.slice(0, 7) < STATEMENT_MIN_MONTH || to.slice(0, 7) > STATEMENT_MAX_SANE_MONTH) return { ok: false };
  if (daysBetween(from, to) + 1 > QUICKBOOKS_MAX_DAYS) return { ok: false };
  return { ok: true, range: { startLocal: from, endLocalInclusive: to, endLocalExclusive: addDays(to, 1) } };
}

export type QuickbooksVisit = { localDate: string; clientName: string; serviceName: string | null };

export type QuickbooksRow = {
  localDate: string;
  type: "Payment" | "Refund";
  cents: number;
  clientName: string;
  serviceName: string | null;
  method: MoneyVia;
  reference: string | null;
};

const PAYMENT_VIA: Partial<Record<StatementKind, MoneyVia>> = {
  collected_card_session: "card",
  collected_card_fee: "card",
  collected_cash: "cash",
  collected_e_transfer: "e_transfer",
  collected_other_external: "other",
};

export const METHOD_LABEL: Record<MoneyVia, string> = { card: "Card", cash: "Cash", e_transfer: "E-transfer", other: "Other" };

export function quickbooksTotalsFromStatement(bucket: StatementBucket): { paymentsCents: number; refundsCents: number; netCents: number } {
  const k = bucket.kinds;
  const fullCardRefunds = k.refunded_card_session.cents + k.refunded_card_fee.cents;
  const paymentsCents = bucket.collectedCents + fullCardRefunds;
  const refundsCents = -(fullCardRefunds + k.refunded_partial.cents);
  return { paymentsCents, refundsCents, netCents: paymentsCents + refundsCents };
}

type DateOf = (visit: QuickbooksVisit, at: string | undefined) => string;

function rowsForLine(line: StatementMoneyLine, visit: QuickbooksVisit, dateOf: DateOf): QuickbooksRow[] {
  if (typeof line.cents !== "number" || !Number.isInteger(line.cents) || line.cents <= 0) return [];
  const base = { clientName: visit.clientName, serviceName: visit.serviceName, reference: line.reference ?? null };
  const payVia = PAYMENT_VIA[line.kind];
  if (payVia) return [{ ...base, localDate: dateOf(visit, line.at), type: "Payment", cents: line.cents, method: payVia }];
  if (line.kind === "refunded_card_session" || line.kind === "refunded_card_fee") {
    return [
      { ...base, localDate: dateOf(visit, line.at), type: "Payment", cents: line.cents, method: "card" },
      { ...base, localDate: dateOf(visit, line.refundAt), type: "Refund", cents: -line.cents, method: "card", reference: line.refundReference ?? base.reference },
    ];
  }
  if (line.kind === "refunded_partial") return [{ ...base, localDate: dateOf(visit, line.at), type: "Refund", cents: -line.cents, method: line.via ?? "other" }];
  return [];
}

function transactionDate(timezone: string): DateOf {
  return (_visit, at) => {
    const t = at ? Date.parse(at) : Number.NaN;
    if (!Number.isFinite(t)) throw new QuickbooksReconciliationError("a payment or refund has no recorded time");
    return localDateString(new Date(t), timezone);
  };
}

export class QuickbooksReconciliationError extends Error {}

export function quickbooksRows(statement: Statement, visits: ReadonlyMap<string, QuickbooksVisit>, opts?: QuickbooksRowsOptions): QuickbooksRow[] {
  const dateOf: DateOf = opts ? transactionDate(opts.timezone) : (visit) => visit.localDate;
  const rows: QuickbooksRow[] = [];
  for (const v of statement.visits) {
    const info = visits.get(v.appointmentId);
    if (!info) throw new QuickbooksReconciliationError("visit without details");
    const payments: QuickbooksRow[] = [];
    const refunds: QuickbooksRow[] = [];
    for (const line of v.lines) for (const r of rowsForLine(line, info, dateOf)) (r.type === "Payment" ? payments : refunds).push(r);
    rows.push(...payments, ...refunds);
  }
  const want = quickbooksTotalsFromStatement(statement.all);
  const paid = rows.filter((r) => r.cents > 0).reduce((n, r) => n + r.cents, 0);
  const refunded = rows.filter((r) => r.cents < 0).reduce((n, r) => n + r.cents, 0);
  if (statement.reconciliation.rowsWithoutAppointment !== 0 || paid !== want.paymentsCents || refunded !== want.refundsCents) {
    throw new QuickbooksReconciliationError("export does not reconcile with the statement");
  }
  if (!opts) return rows;
  const inRange = (d: string) => !opts.range || (d >= opts.range.startLocal && d <= opts.range.endLocalInclusive);
  return rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => inRange(r.localDate))
    .sort((a, b) => a.r.localDate.localeCompare(b.r.localDate) || a.i - b.i)
    .map(({ r }) => r);
}

export type QuickbooksDateFormat = "MM/DD/YYYY" | "DD/MM/YYYY";

export function quickbooksDateFormat(country: PaymentCountry | null): QuickbooksDateFormat {
  return country === "US" ? "MM/DD/YYYY" : "DD/MM/YYYY";
}

export function quickbooksDate(localDate: string, format: QuickbooksDateFormat): string {
  const m = ISO_DATE.exec(localDate);
  if (!m) throw new QuickbooksReconciliationError("bad date");
  return format === "MM/DD/YYYY" ? `${m[2]}/${m[3]}/${m[1]}` : `${m[3]}/${m[2]}/${m[1]}`;
}

export function decimal(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

const AMOUNT_AT: ReadonlySet<number> = new Set([QUICKBOOKS_COLUMNS.indexOf("Amount")]);

export function quickbooksCsv(rows: readonly QuickbooksRow[], currency: string, dateFormat: QuickbooksDateFormat): string {
  const cur = currency.toUpperCase();
  const lines = [statementCsvLine([...QUICKBOOKS_COLUMNS])];
  for (const r of rows) {
    const description = [r.type, r.clientName, r.serviceName].filter((x): x is string => typeof x === "string" && x.trim().length > 0).join(" - ");
    lines.push(statementCsvLine([quickbooksDate(r.localDate, dateFormat), description, decimal(r.cents), r.clientName, r.serviceName ?? "", METHOD_LABEL[r.method], "", r.reference ?? "", cur], AMOUNT_AT));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function quickbooksCsvFileName(range: QuickbooksRange, basis: QuickbooksDateBasis = "visit"): string {
  const prefix = basis === "transaction" ? "quickbooks-payments-by-transaction-date" : "quickbooks-payments";
  return `${prefix}-${range.startLocal}-to-${range.endLocalInclusive}.csv`;
}
