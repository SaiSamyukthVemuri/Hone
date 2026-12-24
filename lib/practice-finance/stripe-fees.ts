import type { CategorySet } from "./categories";
import { expenseParts, isLive, type ExpensePart, type PracticeExpense } from "./expense";
import type { Period } from "./period";

export type StripeRecord = {
  readonly id: string;
  readonly type: string;
  readonly category: string | null;
  readonly sourceId: string | null;
  readonly paymentIntentId: string | null;
  readonly chargeId: string | null;
  readonly createdAt: string;
  readonly currency: string;
  readonly amountCents: number;
  readonly stripeFeeCents: number;
  readonly feeTaxCents: number;
  readonly applicationFeeCents: number;
  readonly otherFeeCents: number;
};

export type CardPayment = {
  readonly id: string;
  readonly visitDate: string;
  readonly paymentIntentId: string | null;
  readonly chargeId: string | null;
  readonly amountCents: number;
  readonly honeFeeUnchecked?: boolean;
};

export type FeeRow = {
  readonly id: string;
  readonly date: string;
  readonly kind: FeeRowKind;
  readonly currency: string;
  readonly stripeCents: number;
  readonly taxCents: number;
  readonly honeCents: number;
  readonly disputedCents: number;
};

export type FeeRowKind = "payment" | "refund" | "dispute" | "payout" | "tax" | "hone_return" | "hone_again" | "other";
export const FEE_ROW_TITLE: Record<FeeRowKind, string> = {
  payment: "Card payment",
  refund: "Refund",
  dispute: "Card dispute",
  payout: "Payout fee",
  tax: "Tax on Stripe charges",
  hone_return: "Hone transaction fee returned",
  hone_again: "Hone transaction fee after a failed refund",
  other: "Other Stripe charge",
};

// Constraint: complete means Stripe was read back to the first payment that matters; through is a studio date.
export type StripeReadState = { readonly checkedAt: string | null; readonly through: string | null; readonly complete: boolean; readonly failed: boolean };
export const NOT_READ: StripeReadState = { checkedAt: null, through: null, complete: false, failed: false };

type Loose = { readonly date: string; readonly currency: string; readonly cents: number };

// Constraint: from is a month's first day, as costs are typed by month; null means the owner hasn't started.
export type StripeFeeBook = {
  readonly from: string | null;
  readonly honeFrom: string | null;
  readonly read: StripeReadState;
  readonly rows: readonly FeeRow[];
  readonly unmatched: readonly Loose[];
  readonly unclear: readonly Loose[];
  readonly pending: ReadonlyArray<{ readonly id: string; readonly date: string; readonly cents: number }>;
  readonly unchecked: readonly string[];
  readonly testMode?: boolean;
};

export const STRIPE_FEE_LABEL = "Stripe processing fees";
export const HONE_FEE_LABEL = "Hone transaction fee";
export const FEE_TAX_LABEL = "Tax on payment fees";
export const RECORDED_FEE_LABEL = "Processing fees you recorded";
export const NET_AFTER_FEES_LABEL = "Net after payment fees";
export const STRIPE_FEE_KEY = "stripe_fees";
export const HONE_FEE_KEY = "hone_transaction_fees";
export const FEE_TAX_KEY = "stripe_fee_tax";
export const RECORDED_FEE_KEY = "recorded_processing_fees";

const firstOfMonth = (date: string) => `${date.slice(0, 8)}01`;
const PAYMENT = new Set(["charge", "payment"]);
const REFUND = new Set(["refund", "payment_refund", "refund_failure", "payment_failure_refund", "payment_reversal"]);
// Constraint: money that only moves between the studio's Stripe balance and its bank: never income, never a cost.
const MOVES = /^(payout|transfer|topup|reserve|payment_network_reserve|advance|connect_collection_transfer|inbound_transfer|payment_unreconciled)/;
const namesHoneReturn = (r: StripeRecord) => r.type === "application_fee_refund" || (r.sourceId?.startsWith("fr_") ?? false);
// Constraint: how Stripe records a returned Hone fee. It uses the same shape for corrections of its own.
const isFeeGivenBack = (r: StripeRecord) => !namesHoneReturn(r) && r.type === "adjustment" && r.category === "fee" && r.amountCents > 0 && /^(ch|py|re|pyr)_/.test(r.sourceId ?? "");
// Constraint: seen in both sandboxes: a fee returned by hand names the failed refund it was taken again for.
const isReturnOfRetaken = (r: StripeRecord) => isFeeGivenBack(r) && /^(re|pyr)_/.test(r.sourceId ?? "");

const isDispute = (r: StripeRecord) => r.category === "dispute" || r.category === "dispute_reversal";
const sumOf = (list: readonly StripeRecord[]) => list.reduce((n, r) => n + r.amountCents, 0);

// Constraint: Stripe never says if a dispute is pending or lost, only that its money is still gone.
function moneyGivenUp(onCharge: readonly StripeRecord[]): number[] {
  const refunds = onCharge.filter((r) => REFUND.has(r.type) && r.amountCents < 0).map((r) => -r.amountCents);
  const disputes = new Map<string, number>();
  for (const r of onCharge) if (isDispute(r)) disputes.set(r.sourceId ?? r.id, (disputes.get(r.sourceId ?? r.id) ?? 0) - r.amountCents);
  return [...refunds, ...[...disputes.values()].filter((cents) => cents > 0)];
}

// Constraint: Hone returns its share of some or all of that money, within one cent of rounding for each part.
function isShareOfFee(returned: number, fee: number, paid: number, parts: readonly number[]): boolean {
  if (returned > fee || paid <= 0) return false;
  const reached = new Map([[0, 0]]);
  for (const part of parts) for (const [cents, count] of [...reached]) {
    const next = Math.min(paid, cents + part);
    reached.set(next, Math.max(count + 1, reached.get(next) ?? 0));
  }
  return [...reached].some(([cents, count]) => (cents === paid ? returned === fee : count > 0 && Math.abs(returned - Math.round((fee * cents) / paid)) <= count));
}

type GivenBack = "hone" | "stripe" | "unclear";

// Constraint: only amounts on the same charge decide whose fee came back; what they don't settle stays unclear.
function whoseFeeCameBack(r: StripeRecord, onCharge: readonly StripeRecord[]): GivenBack {
  if (isReturnOfRetaken(r)) {
    const same = onCharge.filter((x) => x.sourceId === r.sourceId && x.currency === r.currency);
    const taken = same.filter((x) => REFUND.has(x.type)).reduce((n, x) => n + x.applicationFeeCents, 0);
    if (taken > 0) return sumOf(same.filter(isFeeGivenBack)) <= taken ? "hone" : "unclear";
  }
  const payment = onCharge.find((r) => PAYMENT.has(r.type));
  if (!payment) return "unclear";
  if (payment.applicationFeeCents === 0) return "stripe";
  const back = onCharge.filter((x) => (isFeeGivenBack(x) && !isReturnOfRetaken(x)) || namesHoneReturn(x));
  if (isReturnOfRetaken(r) || back.some((x) => x.currency !== payment.currency)) return "unclear";
  return isShareOfFee(sumOf(back), payment.applicationFeeCents, payment.amountCents, moneyGivenUp(onCharge)) ? "hone" : "unclear";
}

function kindOf(r: StripeRecord, givenBack: GivenBack | null): FeeRowKind {
  if (namesHoneReturn(r) || givenBack === "hone") return "hone_return";
  if (PAYMENT.has(r.type)) return "payment";
  if (REFUND.has(r.type) && r.applicationFeeCents > 0) return "hone_again";
  if (REFUND.has(r.type)) return "refund";
  if (isDispute(r)) return "dispute";
  if (r.type === "tax_fee") return "tax";
  if (r.type.startsWith("payout")) return "payout";
  return "other";
}

const isStripeCharge = (r: StripeRecord, kind: FeeRowKind) => kind !== "hone_return" && (r.type === "stripe_fee" || r.type === "stripe_fx_fee" || r.category === "fee" || r.category === "network_cost");

// Constraint: a cost is positive and money given back is negative; each Stripe amount lands in exactly one line.
function costOf(r: StripeRecord, kind: FeeRowKind): { stripe: number; tax: number; hone: number } {
  return {
    stripe: r.stripeFeeCents + r.otherFeeCents - (isStripeCharge(r, kind) && r.type !== "tax_fee" ? r.amountCents : 0),
    tax: r.feeTaxCents - (r.type === "tax_fee" ? r.amountCents : 0),
    hone: r.applicationFeeCents - (kind === "hone_return" ? r.amountCents : 0),
  };
}

// Constraint: a fee is dated by its visit, like its revenue; a charge without a payment keeps Stripe's date.
export function buildStripeFeeBook(input: {
  from: string;
  read: StripeReadState;
  records: readonly StripeRecord[];
  payments: readonly CardPayment[];
  localDate: (iso: string) => string;
}): StripeFeeBook {
  const { from } = input;
  const byIntent = new Map(input.payments.flatMap((p) => (p.paymentIntentId ? [[p.paymentIntentId, p] as const] : [])));
  const byCharge = new Map(input.payments.flatMap((p) => (p.chargeId ? [[p.chargeId, p] as const] : [])));
  const rows: FeeRow[] = [];
  const unmatched: Loose[] = [];
  const unclear: Loose[] = [];
  const recorded = new Set<string>();
  let honeDay: string | null = null;
  const records = [...new Map(input.records.map((x) => [x.id, x] as const)).values()];
  const onCharge = new Map<string, StripeRecord[]>();
  for (const r of records) if (r.chargeId) onCharge.set(r.chargeId, [...(onCharge.get(r.chargeId) ?? []), r]);
  const takenElsewhere = (r: StripeRecord) => !!r.chargeId && (onCharge.get(r.chargeId) ?? []).some((x) => PAYMENT.has(x.type));
  for (const r of records) {
    const payment = (r.paymentIntentId ? byIntent.get(r.paymentIntentId) : undefined) ?? (r.chargeId ? byCharge.get(r.chargeId) : undefined);
    const givenBack = isFeeGivenBack(r) ? whoseFeeCameBack(r, onCharge.get(r.chargeId ?? "") ?? []) : null;
    const kind = kindOf(r, givenBack);
    if (payment && kind === "payment") recorded.add(payment.id);
    const date = payment?.visitDate ?? input.localDate(r.createdAt);
    if (date < from) continue;
    const cost = costOf(r, kind);
    const currency = r.currency.toUpperCase();
    const loose = (list: Loose[], cents: number) => { if (cents !== 0) list.push({ date, currency, cents }); };
    if (!payment && takenElsewhere(r) && (givenBack === "hone" || givenBack === "unclear")) { loose(unmatched, -r.amountCents); continue; }
    if (givenBack === "unclear") { loose(unclear, -r.amountCents); continue; }
    if (!payment && kind === "hone_again" && !takenElsewhere(r)) { loose(unclear, cost.stripe + cost.tax + cost.hone); continue; }
    if (!payment && (kind === "payment" || kind === "refund" || kind === "hone_again" || kind === "dispute")) { loose(unmatched, cost.stripe + cost.tax + cost.hone); continue; }
    if (kind === "other" && !isStripeCharge(r, kind) && !MOVES.test(r.type)) loose(unmatched, -r.amountCents);
    const disputedCents = kind === "dispute" ? -r.amountCents : 0;
    if (kind !== "payment" && cost.stripe === 0 && cost.tax === 0 && cost.hone === 0 && disputedCents === 0) continue;
    if (cost.hone !== 0) for (const day of [date, input.localDate(r.createdAt)]) if (honeDay === null || day < honeDay) honeDay = day;
    rows.push({ id: r.id, date, kind, currency, stripeCents: cost.stripe, taxCents: cost.tax, honeCents: cost.hone, disputedCents });
  }
  const pending = input.payments.filter((p) => p.visitDate >= from && !recorded.has(p.id)).map((p) => ({ id: p.id, date: p.visitDate, cents: p.amountCents }));
  // Constraint: a fee recorded by hand can carry any day of its month, so the question starts on the first.
  const unchecked = input.payments.filter((p) => p.honeFeeUnchecked && p.visitDate >= from && recorded.has(p.id)).map((p) => p.visitDate);
  return { from, honeFrom: honeDay && firstOfMonth(honeDay), read: input.read, rows, unmatched, unclear, pending, unchecked };
}

export const NO_STRIPE_FEES: StripeFeeBook = { from: null, honeFrom: null, read: NOT_READ, rows: [], unmatched: [], unclear: [], pending: [], unchecked: [] };

type Book = StripeFeeBook | null | undefined;
const askedOn = (book: Book, date: string) => !!book?.from && date >= book.from;

const maybeHone = (categoryKey: string, book: Book, date: string) => categoryKey === "platform_fees" && !!book?.honeFrom && date >= book.honeFrom;
const maybeRecorded = (categoryKey: string, book: Book, date: string) => askedOn(book, date) && (categoryKey === "processing_fees" || maybeHone(categoryKey, book, date));

// Constraint: a hand-recorded cost Stripe's records may hold is added only when the owner says it is another cost.
export function countsPart(e: Pick<PracticeExpense, "incurredOn" | "stripeFeeOverlap">, part: Pick<ExpensePart, "categoryKey">, book: Book): boolean {
  return !maybeRecorded(part.categoryKey, book, e.incurredOn) || e.stripeFeeOverlap === "separate";
}

export type HandRecorded = { readonly expense: PracticeExpense; readonly cents: number; readonly about: "stripe" | "hone" };

export function handRecordedFees(book: Book, period: Period, currency: string, expenses: readonly PracticeExpense[], categories: CategorySet): HandRecorded[] {
  return expenses.flatMap((e) => {
    if (!isLive(e) || e.currency.toUpperCase() !== currency.toUpperCase() || !inside(e.incurredOn, period) || !askedOn(book, e.incurredOn)) return [];
    const parts = expenseParts(e, categories).filter((p) => maybeRecorded(p.categoryKey, book, e.incurredOn));
    const cents = parts.reduce((n, p) => n + p.costCents, 0);
    return cents === 0 ? [] : [{ expense: e, cents, about: parts.every((p) => maybeHone(p.categoryKey, book, e.incurredOn)) ? "hone" as const : "stripe" as const }];
  });
}

export type PeriodFees = {
  readonly stripeCents: number;
  readonly taxCents: number;
  readonly honeCents: number;
  readonly honeCount: number;
  readonly honeRetakenCents: number;
  readonly payments: number;
  readonly pendingCount: number;
  readonly pendingCents: number;
  readonly noFeeCount: number;
  readonly foreignCount: number;
  readonly honeForeignCount: number;
  readonly foreignIn: readonly string[];
  readonly disputedCents: number;
  readonly unmatchedCents: number;
  readonly unclearCount: number;
  readonly uncheckedCount: number;
  readonly unclearBackCents: number;
  readonly unclearTakenCents: number;
  readonly otherCurrency: ReadonlyArray<{ readonly currency: string; readonly cents: number }>;
  readonly undecided: readonly HandRecorded[];
};

const inside = (date: string, p: Period) => date >= p.start && date <= p.end;

// Constraint: null when Stripe's records apply to no day of the period, which then reads exactly as before.
export function feesForPeriod(book: Book, period: Period, currency: string, expenses: readonly PracticeExpense[], categories: CategorySet): PeriodFees | null {
  if (!book || book.from === null) return null;
  if (period.end < book.from) return null;
  const byHand = handRecordedFees(book, period, currency, expenses, categories);
  const cur = currency.toUpperCase();
  const other = new Map<string, number>();
  const own = (x: { currency: string }, cents: number) => {
    if (x.currency === cur) return true;
    if (cents !== 0) other.set(x.currency, (other.get(x.currency) ?? 0) + cents);
    return false;
  };
  const sum = (list: readonly Loose[]) => list.filter((x) => inside(x.date, period) && own(x, x.cents)).reduce((n, x) => n + x.cents, 0);
  const all = book.rows.filter((r) => inside(r.date, period));
  const rows = all.filter((r) => own(r, r.stripeCents + r.taxCents + r.honeCents));
  const foreign = all.filter((r) => r.currency !== cur && (r.kind === "payment" || r.stripeCents + r.taxCents + r.honeCents !== 0));
  const waiting = book.pending.filter((p) => inside(p.date, period));
  const unmatchedCents = sum(book.unmatched);
  const unclear = book.unclear.filter((x) => inside(x.date, period));
  const uncheckedCount = book.unchecked.filter((date) => inside(date, period)).length;
  return {
    stripeCents: rows.reduce((n, r) => n + r.stripeCents, 0),
    taxCents: rows.reduce((n, r) => n + r.taxCents, 0),
    honeCents: rows.reduce((n, r) => n + r.honeCents, 0),
    honeCount: all.filter((r) => r.honeCents !== 0).length + unclear.length,
    honeRetakenCents: rows.filter((r) => r.kind === "hone_again").reduce((n, r) => n + r.honeCents, 0),
    payments: all.filter((r) => r.kind === "payment").length,
    pendingCount: waiting.length,
    pendingCents: waiting.reduce((n, p) => n + p.cents, 0),
    noFeeCount: rows.filter((r) => r.kind === "payment" && r.stripeCents === 0).length,
    foreignCount: foreign.length,
    honeForeignCount: foreign.filter((r) => r.honeCents !== 0).length,
    foreignIn: [...new Set(foreign.map((r) => r.currency))].sort(),
    disputedCents: rows.reduce((n, r) => n + r.disputedCents, 0),
    unmatchedCents,
    unclearCount: unclear.length,
    uncheckedCount,
    unclearBackCents: -sum(unclear.filter((x) => x.cents < 0)),
    unclearTakenCents: sum(unclear.filter((x) => x.cents > 0)),
    otherCurrency: [...other.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([c, cents]) => ({ currency: c, cents })),
    undecided: byHand.filter((x) => !x.expense.stripeFeeOverlap),
  };
}

export type MissingFees = { readonly pending: number; readonly noFee: number; readonly foreign: number; readonly foreignIn: readonly string[]; readonly toCheck: number };
export const stripeMissing = (f: PeriodFees): MissingFees => ({ pending: f.pendingCount, noFee: f.noFeeCount, foreign: f.foreignCount, foreignIn: f.foreignIn, toCheck: 0 });
export const honeMissing = (f: PeriodFees): MissingFees => ({ pending: f.pendingCount, noFee: 0, foreign: f.honeForeignCount, foreignIn: f.foreignIn, toCheck: f.unclearCount + f.uncheckedCount });
export const undecidedNote = (count: number) => `${count} cost${count === 1 ? "" : "s"} you recorded may already be in Stripe's records.`;

// Constraint: a fee Books does not have is named in words; zero is shown only when Stripe's records say zero.
export function feeText(cents: number, missing: MissingFees, shown: string): string {
  const { pending, noFee, foreign, foreignIn, toCheck } = missing;
  const count = pending + noFee + foreign + toCheck;
  if (count === 0) return shown;
  if (cents !== 0) return `${shown} (${count} ${pending === count ? "pending" : toCheck === count ? "to check" : "missing"})`;
  if (pending === count) return "Pending";
  if (toCheck === count) return "To check";
  if (noFee === count) return "No fee in Stripe's record";
  return foreign === count ? `In ${foreignIn.join(" and ")}, not added` : "Missing";
}

export const uncheckedNote = (f: PeriodFees): string => (f.uncheckedCount === 0 ? "" : `Hone hasn't checked its transaction fee with Stripe for ${f.uncheckedCount} card payment${f.uncheckedCount === 1 ? "" : "s"} yet. The fee is in the totals and may still change.`);

// Constraint: only fees that are not in the totals; an unchecked one is, and has its own sentence.
export function missingFeeNotes(f: PeriodFees): { readonly waiting: string[]; readonly lasting: string[] } {
  const n = (count: number, one: string, more: string) => (count === 0 ? [] : [`${count} ${count === 1 ? one : more}`]);
  return {
    waiting: [
      ...n(f.pendingCount, "card payment is waiting for Stripe's fee record.", "card payments are waiting for Stripe's fee record."),
    ],
    lasting: [
      ...n(f.noFeeCount, "card payment has no fee in Stripe's record.", "card payments have no fee in Stripe's record."),
      ...n(f.foreignCount, `fee is in ${f.foreignIn.join(" and ")} and not added.`, `fees are in ${f.foreignIn.join(" and ")} and not added.`),
      ...n(f.unclearCount, "fee change in Stripe's record is unclear.", "fee changes in Stripe's record are unclear."),
    ],
  };
}

const LINES = [[STRIPE_FEE_KEY, STRIPE_FEE_LABEL, "stripeCents"], [HONE_FEE_KEY, HONE_FEE_LABEL, "honeCents"], [FEE_TAX_KEY, FEE_TAX_LABEL, "taxCents"]] as const;

export function feeRowsFor(book: Book, period: Period, currency: string, key?: string): Array<{ id: string; date: string; title: string; label: string; cents: number }> {
  if (!book) return [];
  const cur = currency.toUpperCase();
  return book.rows.filter((r) => r.currency === cur && inside(r.date, period)).flatMap((r) => LINES
    .filter(([k, , field]) => (key === undefined || key === "processing_fees" || key === k) && r[field] !== 0)
    .map(([k, label, field]) => ({ id: `${r.id}:${k}`, date: r.date, title: FEE_ROW_TITLE[r.kind], label, cents: r[field] })));
}

export function feeProblems(book: Book, fees: PeriodFees | null, period: Period, todayLocal: string): string[] {
  if (!book || !fees) return [];
  const until = period.end < todayLocal ? period.end : todayLocal;
  const out: string[] = [];
  if (!book.read.complete || (book.read.through ?? "") < until) out.push("Stripe's fee records haven't been read for the whole period yet. Press Check Stripe now in Profit and loss, then export again.");
  const { waiting, lasting } = missingFeeNotes(fees);
  if (fees.uncheckedCount > 0) out.push(`${fees.uncheckedCount} card payment${fees.uncheckedCount === 1 ? " is" : "s are"} waiting for Hone to check its transaction fee with Stripe. Press Check Stripe now in Profit and loss, then export again. If it stays, contact Hone.`);
  out.push(...waiting, ...lasting.map((x) => `${x} To export, choose a later first month in Profit and loss and record those fees yourself, or stop using Stripe's fees there.`));
  if (fees.undecided.length > 0) out.push(`${undecidedNote(fees.undecided.length)} Answer the question in Profit and loss first.`);
  return out;
}
