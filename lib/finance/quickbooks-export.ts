import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";
import { addDays } from "@/lib/booking/tz";
import { statementCsvLine } from "@/lib/finance/statement-csv";
import type { MoneyVia, Statement, StatementBucket, StatementKind, StatementMoneyLine, StatementPlatformFee } from "@/lib/finance/statement";
import { STATEMENT_MAX_SANE_MONTH, STATEMENT_MIN_MONTH } from "@/lib/finance/statement-period";

export const QUICKBOOKS_COLUMNS = ["Date", "Description", "Amount", "Client", "Service", "Method", "Stripe fee", "Reference", "Currency"] as const;
// Constraint: only in a file with a platform fee, so every other studio's file stays as it was.
export const PLATFORM_FEE_COLUMNS = ["Hone transaction fee", "Hone transaction fee returned", "Hone transaction fee note"] as const;
export const PLATFORM_FEE_RETURN_UNKNOWN = "What Hone returned is not known yet";

export const QUICKBOOKS_MAX_DAYS = 366;

export type QuickbooksRange = { startLocal: string; endLocalInclusive: string; endLocalExclusive: string };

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
  platformFee?: StatementPlatformFee;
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

function rowsForLine(line: StatementMoneyLine, visit: QuickbooksVisit): QuickbooksRow[] {
  if (typeof line.cents !== "number" || !Number.isInteger(line.cents) || line.cents <= 0) return [];
  const base = { localDate: visit.localDate, clientName: visit.clientName, serviceName: visit.serviceName, reference: line.reference ?? null };
  const payVia = PAYMENT_VIA[line.kind];
  const fee = line.platformFee ? { platformFee: line.platformFee } : {};
  if (payVia) return [{ ...base, type: "Payment", cents: line.cents, method: payVia, ...fee }];
  if (line.kind === "refunded_card_session" || line.kind === "refunded_card_fee") {
    return [
      { ...base, type: "Payment", cents: line.cents, method: "card", ...fee },
      { ...base, type: "Refund", cents: -line.cents, method: "card", reference: line.refundReference ?? base.reference },
    ];
  }
  if (line.kind === "refunded_partial") return [{ ...base, type: "Refund", cents: -line.cents, method: line.via ?? "other" }];
  return [];
}

export class QuickbooksReconciliationError extends Error {}

export function quickbooksRows(statement: Statement, visits: ReadonlyMap<string, QuickbooksVisit>): QuickbooksRow[] {
  const rows: QuickbooksRow[] = [];
  for (const v of statement.visits) {
    const info = visits.get(v.appointmentId);
    if (!info) throw new QuickbooksReconciliationError("visit without details");
    const payments: QuickbooksRow[] = [];
    const refunds: QuickbooksRow[] = [];
    for (const line of v.lines) for (const r of rowsForLine(line, info)) (r.type === "Payment" ? payments : refunds).push(r);
    rows.push(...payments, ...refunds);
  }
  const want = quickbooksTotalsFromStatement(statement.all);
  const paid = rows.filter((r) => r.cents > 0).reduce((n, r) => n + r.cents, 0);
  const refunded = rows.filter((r) => r.cents < 0).reduce((n, r) => n + r.cents, 0);
  if (statement.reconciliation.rowsWithoutAppointment !== 0 || paid !== want.paymentsCents || refunded !== want.refundsCents) {
    throw new QuickbooksReconciliationError("export does not reconcile with the statement");
  }
  return rows;
}

export type QuickbooksDateFormat = "MM/DD/YYYY" | "DD/MM/YYYY";

export function quickbooksDateFormat(country: PaymentCountry | null): QuickbooksDateFormat {
  return country === "US" ? "MM/DD/YYYY" : "DD/MM/YYYY";
}

function quickbooksDate(localDate: string, format: QuickbooksDateFormat): string {
  const m = ISO_DATE.exec(localDate);
  if (!m) throw new QuickbooksReconciliationError("bad date");
  return format === "MM/DD/YYYY" ? `${m[2]}/${m[3]}/${m[1]}` : `${m[3]}/${m[2]}/${m[1]}`;
}

function decimal(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

const AMOUNT_AT: ReadonlySet<number> = new Set([QUICKBOOKS_COLUMNS.indexOf("Amount"), QUICKBOOKS_COLUMNS.length, QUICKBOOKS_COLUMNS.length + 1]);

export const hasPlatformFees = (rows: readonly QuickbooksRow[]): boolean => rows.some((r) => r.platformFee);
export const platformFeeCells = (r: QuickbooksRow): [string, string, string] => {
  if (!r.platformFee) return ["", "", ""];
  const { cents, returnedCents } = r.platformFee;
  return returnedCents === null ? [decimal(cents), "", PLATFORM_FEE_RETURN_UNKNOWN] : [decimal(cents), decimal(returnedCents), ""];
};

export function quickbooksCsv(rows: readonly QuickbooksRow[], currency: string, dateFormat: QuickbooksDateFormat): string {
  const cur = currency.toUpperCase();
  const withFees = hasPlatformFees(rows);
  const lines = [statementCsvLine([...QUICKBOOKS_COLUMNS, ...(withFees ? PLATFORM_FEE_COLUMNS : [])])];
  for (const r of rows) {
    const description = [r.type, r.clientName, r.serviceName].filter((x): x is string => typeof x === "string" && x.trim().length > 0).join(" - ");
    lines.push(statementCsvLine([quickbooksDate(r.localDate, dateFormat), description, decimal(r.cents), r.clientName, r.serviceName ?? "", METHOD_LABEL[r.method], "", r.reference ?? "", cur, ...(withFees ? platformFeeCells(r) : [])], AMOUNT_AT));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function quickbooksCsvFileName(range: QuickbooksRange): string {
  return `quickbooks-payments-${range.startLocal}-to-${range.endLocalInclusive}.csv`;
}
