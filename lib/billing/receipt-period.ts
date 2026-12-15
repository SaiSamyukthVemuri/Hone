import { addDays, formatLocalDateLabel } from "@/lib/booking/tz";
import { isRealLocalDate } from "@/lib/business-analytics/period";
import { isYearMonth, monthRange } from "@/lib/finance/statement-period";

export const RECEIPT_PERIOD_CHOICES = {
  recent: "Latest 10",
  month: "Month",
  year: "Year",
  custom: "Custom dates",
  history: "Full history",
} as const;

type ReceiptPeriodKind = keyof typeof RECEIPT_PERIOD_CHOICES;

export type ReceiptPeriodParams = {
  receipt_period?: string | string[];
  receipt_month?: string | string[];
  receipt_year?: string | string[];
  receipt_from?: string | string[];
  receipt_to?: string | string[];
};

export type ReceiptPeriod =
  | { kind: "recent" }
  | { kind: "history" }
  | { kind: "month" | "year" | "custom"; startLocal: string; endLocalExclusive: string };

export type ResolvedReceiptPeriod =
  | { ok: true; period: ReceiptPeriod }
  | { ok: false; kind: ReceiptPeriodKind; message: string };

export function resolveReceiptPeriod(params: ReceiptPeriodParams, today: string): ResolvedReceiptPeriod {
  const kind = params.receipt_period ?? "recent";
  if (kind === "recent" || kind === "history") return { ok: true, period: { kind } };
  if (kind === "month") {
    const month = params.receipt_month;
    if (typeof month !== "string" || !isYearMonth(month) || !isRealLocalDate(`${month}-01`) || month > today.slice(0, 7)) {
      return { ok: false, kind, message: "Choose a valid receipt month." };
    }
    const { startLocal, endLocalExclusive } = monthRange(month);
    return { ok: true, period: { kind, startLocal, endLocalExclusive } };
  }
  if (kind === "year") {
    const year = params.receipt_year;
    if (typeof year !== "string" || !isRealLocalDate(`${year}-01-01`) || `${year}-01-01` > today) {
      return { ok: false, kind, message: "Choose a valid receipt year." };
    }
    return { ok: true, period: { kind, startLocal: `${year}-01-01`, endLocalExclusive: `${Number(year) + 1}-01-01` } };
  }
  if (kind === "custom") {
    const { receipt_from: startLocal, receipt_to: endLocal } = params;
    if (!isRealLocalDate(startLocal) || !isRealLocalDate(endLocal) || startLocal > endLocal || endLocal > today) {
      return { ok: false, kind, message: "Choose a valid first and last receipt date." };
    }
    return { ok: true, period: { kind, startLocal, endLocalExclusive: addDays(endLocal, 1) } };
  }
  return { ok: false, kind: "recent", message: "Choose a receipt period." };
}

export const PERIOD_RECEIPT_PDF_MAX_RECEIPTS = 500;
export const PERIOD_RECEIPT_PDF_MAX_BYTES = 4_000_000;

export function describeReceiptPeriodDownload(period: ReceiptPeriod): { label: string; fields: Record<string, string> } | null {
  if (period.kind === "recent") return null;
  if (period.kind === "history") {
    return { label: "Full receipt history", fields: { receipt_period: "history" } };
  }
  if (period.kind === "month") {
    const month = period.startLocal.slice(0, 7);
    return { label: monthRange(month).label, fields: { receipt_period: "month", receipt_month: month } };
  }
  if (period.kind === "year") {
    const year = period.startLocal.slice(0, 4);
    return { label: year, fields: { receipt_period: "year", receipt_year: year } };
  }
  const from = period.startLocal;
  const to = addDays(period.endLocalExclusive, -1);
  const label = from === to ? formatLocalDateLabel(from) : `${formatLocalDateLabel(from)} to ${formatLocalDateLabel(to)}`;
  return { label, fields: { receipt_period: "custom", receipt_from: from, receipt_to: to } };
}
