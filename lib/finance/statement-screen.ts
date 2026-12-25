import { formatRecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import { BALANCE_OWING_LABEL, balanceOwingText, PART_PAID_LABEL, partPaid, type PartPaid, partPaidText, PAYMENT_NOT_CONFIRMED_LABEL, unconfirmedText } from "@/lib/billing/part-paid";
import { STATEMENT_MONEY_LABELS } from "@/lib/billing/visit-money";
import { balanceBreakdown, feeBasisLabel, formatLocalDate, keptCents, type BalanceDue, type DocumentVisit, type FeeItem, type StatementDocument, type UnknownReason, type VisitState, UNKNOWN_REASON_COPY } from "@/lib/finance/statement-document";
import { clientDisplayName } from "@/lib/clients/identity";
import { foldForSearch } from "@/lib/clients/name-search";
import { AMOUNT_KINDS, type StatementKind, type StatementMoneyLine } from "@/lib/finance/statement";
import { DIRECTORY_PAGE_SIZES, type FinderClient } from "@/lib/finance/statement-directory";
import { STATEMENT_METHOD_LABELS, STATEMENT_NO_TOTAL } from "@/lib/finance/statement-copy";
import { splitCurrency } from "@/lib/finance/statement-money";
import { resolveStatementMonth, type YearMonth } from "@/lib/finance/statement-period";

export const STATEMENTS_BASE = "/financials/statements";
export const STUDIO_STATEMENT_BASE = "/financials/statement";

export type StatementsTab = "studio" | "clients";
export const STATEMENT_TABS: readonly { key: StatementsTab; label: string }[] = [
  { key: "studio", label: "Studio" },
  { key: "clients", label: "Clients" },
];

export function tabHref(tab: StatementsTab, month: YearMonth): string {
  return tab === "studio" ? `${STUDIO_STATEMENT_BASE}?month=${month}` : `${STATEMENTS_BASE}?month=${month}`;
}

export function clientsListHref(month: YearMonth, page = 1): string {
  return page > 1 ? `${STATEMENTS_BASE}?month=${month}&page=${page}` : `${STATEMENTS_BASE}?month=${month}`;
}

export type ClientView = "month" | "history";

export function clientStatementHref(clientId: string, month: YearMonth, view: ClientView = "month"): string {
  return `${STATEMENTS_BASE}/${encodeURIComponent(clientId)}?month=${month}${view === "history" ? "&view=history" : ""}`;
}

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export function parseClientsParams(
  sp: { month?: string | string[]; page?: string | string[] },
  currentMonth: YearMonth,
): { month: YearMonth; fellBack: boolean; page: number } {
  const { month, fellBack } = resolveStatementMonth(sp.month, currentMonth);
  const raw = one(sp.page);
  const n = raw !== undefined && /^\d{1,6}$/.test(raw) ? Number(raw) : 1;
  return { month, fellBack, page: n >= 1 ? n : 1 };
}

export function statementExportHref(clientId: string, month: string, view: ClientView, format: "legacy" | "v2" = "legacy"): string {
  return `${STATEMENTS_BASE}/${encodeURIComponent(clientId)}/export.csv?month=${month}${view === "history" ? "&view=history" : ""}${format === "v2" ? "&format=v2" : ""}`;
}
export function statementPrintHref(clientId: string, month: string, view: ClientView): string {
  return `${STATEMENTS_BASE}/${encodeURIComponent(clientId)}/print?month=${month}${view === "history" ? "&view=history" : ""}`;
}

export function parseClientView(raw: string | string[] | undefined): ClientView {
  return one(raw) === "history" ? "history" : "month";
}

export function lastVisitDetail(lastVisitLocalDate: string | null | undefined): string {
  return lastVisitLocalDate ? `Last visit ${formatLocalDate(lastVisitLocalDate)}` : "No visits";
}

export function finderOptionLine(args: { monthLabel: string; monthVisitCount: number | null; sameNameAsAnother: boolean; lastVisit: string | null | undefined; lastVisitsLoaded: boolean; showMonthCount?: boolean }): string {
  const { monthLabel, monthVisitCount, sameNameAsAnother, lastVisit, lastVisitsLoaded, showMonthCount = true } = args;
  if (!showMonthCount) return sameNameAsAnother ? (lastVisitsLoaded && lastVisit ? lastVisitDetail(lastVisit) : "Same name as another client") : "";
  const month =
    monthVisitCount === null
      ? `Visit count for ${monthLabel} unavailable`
      : monthVisitCount === 0
        ? `No visits in ${monthLabel} · opens full history`
        : `${monthVisitCount} ${monthVisitCount === 1 ? "visit" : "visits"} in ${monthLabel}`;
  if (!sameNameAsAnother) return month;
  const detail = lastVisitsLoaded && lastVisit ? lastVisitDetail(lastVisit) : "Same name as another client";
  return `${month} · ${detail}`;
}

export const VISIT_STATE_LABEL: Record<VisitState, string> = {
  paid: "Paid",
  unknown: PAYMENT_NOT_CONFIRMED_LABEL,
  confirmed_unpaid: "Not paid",
  adjusted: "Waived or refunded",
  no_charge: "No charge",
};

const sumLines = (lines: DocumentVisit["lines"], kind: StatementKind, preBill = true) => lines.reduce((n, l) => n + (l.kind === kind && (preBill || l.preBill !== true) ? l.cents ?? 0 : 0), 0);

const unconfirmedCents = (v: DocumentVisit) => v.lines.reduce((n, l) => n + (l.unconfirmedCents ?? 0), 0);

export function visitPartPaid(v: DocumentVisit): PartPaid | null {
  if (v.state !== "confirmed_unpaid" || v.owedCents === null || v.fee.state !== "recorded") return null;
  const billed = v.lines.some((l) => l.kind === "bill_note");
  const reducedCents = v.lines.reduce((n, l) => n + (l.kind === "bill_note" ? l.reducedCents ?? 0 : 0), 0);
  const refundedInBillCents = billed ? sumLines(v.lines, "refunded_card_session", false) : 0;
  return partPaid({
    totalCents: v.fee.cents,
    owedCents: v.owedCents,
    waivedCents: v.waivedCents,
    returnedCents: Math.max(0, sumLines(v.lines, "refunded_partial") + refundedInBillCents - reducedCents),
    unconfirmedCents: unconfirmedCents(v),
    insurerCents: v.insurerCents,
  });
}

export type VisitBalanceState = { kind: "part"; partPaid: PartPaid } | { kind: "not_confirmed"; reason: UnknownReason };
const UNCONFIRMED_MONEY: readonly UnknownReason[] = ["payment_unresolved", "other_currency", "unreadable_record"];

export function visitBalanceState(v: DocumentVisit): VisitBalanceState | null {
  const part = visitPartPaid(v);
  if (part) return { kind: "part", partPaid: part };
  const reason = v.reasons.find((r) => UNCONFIRMED_MONEY.includes(r));
  return reason ? { kind: "not_confirmed", reason } : null;
}

export function visitBalanceStatus(b: VisitBalanceState): { label: string; tone: "warning"; reason?: string } {
  return b.kind === "part" ? { label: PART_PAID_LABEL, tone: "warning" } : { label: PAYMENT_NOT_CONFIRMED_LABEL, tone: "warning", reason: UNKNOWN_REASON_COPY[b.reason] };
}

export const REFUNDED_LABEL = STATEMENT_MONEY_LABELS.refunded;

export function unknownReasonLabel(reason: UnknownReason): string {
  return reason === "no_payment_record" || reason === "refund_credit_unverified" ? UNKNOWN_REASON_COPY[reason] : PAYMENT_NOT_CONFIRMED_LABEL;
}

export function visitStateLabel(v: DocumentVisit): string {
  if (v.insurerHold) return v.insurerHold === "waiting" ? "Waiting for insurer" : "Insurance not checked";
  if (visitPartPaid(v)) return PART_PAID_LABEL;
  if (v.state !== "unknown" || visitBalanceState(v)) return VISIT_STATE_LABEL[v.state];
  if (v.refundedCents > 0 && keptCents(v) === 0) return REFUNDED_LABEL;
  return v.reasons[0] ? unknownReasonLabel(v.reasons[0]) : VISIT_STATE_LABEL.unknown;
}

export function visitFeeText(v: DocumentVisit | FeeItem, fmt: (cents: number) => string): string {
  return v.fee.state === "recorded" ? fmt(v.fee.cents) : "Fee not recorded";
}

export function visitFeeWithBasis(v: DocumentVisit | FeeItem, fmt: (cents: number) => string): string {
  const basis = feeBasisLabel(v.fee);
  return basis ? `${visitFeeText(v, fmt)} · ${basis}` : visitFeeText(v, fmt);
}

export function visitTaxText(v: DocumentVisit | FeeItem, fmt: (cents: number) => string): string | null {
  return v.fee.state === "recorded" ? formatRecordedTax(v.fee.tax, (c) => splitCurrency(fmt(c)).amount) : null;
}

export function visitOwedText(v: DocumentVisit, fmt: (cents: number) => string): string | null {
  const amount = (c: number) => splitCurrency(fmt(c)).amount;
  const part = visitPartPaid(v);
  if (part) return partPaidText(part, amount);
  if (v.owedCents === null || v.owedCents <= 0) return null;
  const waiting = unconfirmedCents(v);
  return [balanceOwingText(v.owedCents, amount), ...(waiting > 0 ? [unconfirmedText(waiting, amount)] : [])].join(" · ");
}

export function balanceTaxText(doc: Pick<StatementDocument, "visits" | "balanceDue">, fmt: (cents: number) => string): string | null {
  const b = doc.balanceDue.kind === "established" ? balanceBreakdown(doc.visits) : null;
  return b ? formatRecordedTax(b.tax, (c) => splitCurrency(fmt(c)).amount, b.settledCents) : null;
}

export function moneyLineText(l: StatementMoneyLine, fmt: (cents: number) => string): string {
  if (l.unconfirmedCents) return `${PAYMENT_NOT_CONFIRMED_LABEL}: ${fmt(l.unconfirmedCents)}`;
  return `${STATEMENT_METHOD_LABELS[l.kind]}: ${AMOUNT_KINDS.includes(l.kind) && l.cents !== null ? fmt(l.cents) : STATEMENT_NO_TOTAL}`;
}

export function moneyLineTexts(v: Pick<DocumentVisit | FeeItem, "lines">, fmt: (cents: number) => string): string[] {
  return v.lines
    .filter((l) => l.kind !== "excluded")
    .map((l) => moneyLineText(l, fmt));
}

export const BALANCE_CLEARS_HINT =
  "It appears once every visit's payment is recorded: paid, waived, or noted as still owed against a recorded fee.";

const INSURER_HINT: Partial<Record<string, string>> = {
  insurer_not_answered: "An insurer has not settled its part yet, so no amount is asked of the client.",
  insurance_not_read: "Hone could not check what insurance pays. Reload the page to try again.",
};

export function balanceText(b: BalanceDue, fmt: (cents: number) => string, label: string = BALANCE_OWING_LABEL): { text: string; hint: string | null } {
  return b.kind === "established" ? { text: `${label} ${fmt(b.cents)}`, hint: null } : { text: `${label} is not shown yet.`, hint: INSURER_HINT[b.because] ?? BALANCE_CLEARS_HINT };
}

export function scopeHeading(doc: Pick<StatementDocument, "scope">, monthLabel: string): string {
  return doc.scope.kind === "full_history" ? "Full history" : monthLabel;
}

export const CLIENTS_PAGE_SIZE = DIRECTORY_PAGE_SIZES.default;

export const FINDER_CLIENT_CAP = 5000;
export const FINDER_TOO_MANY = "This studio has more clients than Find a client can search at once. Use the Clients list, which is paged.";
export const FINDER_NO_MATCH = "No client matches that name.";
export const FINDER_PROMPT = "Type part of a name.";

export function sameNameClientIds(clients: readonly FinderClient[]): string[] {
  const byName = new Map<string, string[]>();
  for (const c of clients) {
    const key = foldForSearch(clientDisplayName({ name: c.name, preferred_name: c.preferredName }));
    byName.set(key, [...(byName.get(key) ?? []), c.id]);
  }
  return [...byName.values()].filter((ids) => ids.length > 1).flat();
}

export const FEE_ITEM_STATE_LABEL = { paid: "Paid", settled: "Waived or refunded", unconfirmed: PAYMENT_NOT_CONFIRMED_LABEL } as const;

export const STATEMENT_READ_UNAVAILABLE: Record<string, string> = {
  read_failed: "The statement could not be read, so nothing is shown. No figure is guessed. Try again.",
  too_many_appointments: "This statement covers more appointments than can be read exactly, so it shows nothing rather than part of the record.",
  currency_unknown: "This studio's payment currency is not set, so money cannot be totalled. Nothing is shown.",
  month_out_of_range: "That month is outside the range statements cover (January 2000 to the current month). Nothing is shown.",
  invalid_client: "That client link is not valid. Open the client from the Clients list.",
  client_not_found: "That client was not found in this studio. Open the client from the Clients list.",
  build_failed: "The statement could not be put together from the records, so nothing is shown. No figure is guessed.",
};
export const STATEMENTS_OWNER_ONLY = "Only the studio owner can see statements.";
