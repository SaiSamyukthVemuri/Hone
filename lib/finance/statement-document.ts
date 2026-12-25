import { clientDisplayName } from "@/lib/clients/identity";
import { AMOUNT_KINDS, COLLECTED_KINDS, type RecordedTax, type StatementKind, type StatementMoneyLine } from "@/lib/finance/statement";

export const TOTAL_PAID_DEFINITION =
  "Net collected is money recorded as collected and kept, including a cancellation or no-show fee only once its payment is confirmed. Gross collected also counts payments that were later refunded.";

export type VisitState =
  | "paid"
  | "unknown"
  | "confirmed_unpaid"
  | "adjusted"
  | "no_charge";
export const VISIT_STATES: readonly VisitState[] = ["paid", "unknown", "confirmed_unpaid", "adjusted", "no_charge"];

export type UnknownReason =
  | "no_payment_record"
  | "payment_unresolved"
  | "other_currency"
  | "unreadable_record"
  | "partial_payment_unverified"
  | "refund_credit_unverified";
export const UNKNOWN_REASONS: readonly UnknownReason[] = [
  "no_payment_record",
  "payment_unresolved",
  "other_currency",
  "unreadable_record",
  "partial_payment_unverified",
  "refund_credit_unverified",
];

export type VisitFlag = "fee_not_recorded" | "fee_ambiguous" | "practitioner_unattributed" | "service_not_recorded";
export const VISIT_FLAGS: readonly VisitFlag[] = ["fee_not_recorded", "fee_ambiguous", "practitioner_unattributed", "service_not_recorded"];

export const UNKNOWN_REASON_COPY: Record<UnknownReason, string> = {
  no_payment_record: "No payment recorded",
  payment_unresolved: "A payment or refund is unresolved",
  other_currency: "Paid in another currency",
  unreadable_record: "A payment record could not be read",
  partial_payment_unverified: "Part settled; the rest is not confirmed",
  refund_credit_unverified: "A refund was recorded; what is still owed is not confirmed",
};

export const FEE_NOT_RECORDED_COPY = "Fee not recorded";

export const FEE_BASIS_LABEL = { settlement_quote: "Agreed fee", card_attempt: "Charged", legacy_fee: "Charged" } as const;
export const NOT_COMPLETED_COPY = "Not completed";
export const FEE_REASON_COPY: Record<FeeReason, string> = {
  late_cancellation_fee: "Late cancellation fee",
  no_show_fee: "No-show fee",
  uncompleted_booking_payment: "Payment on an uncompleted booking",
  cancelled_booking_payment: "Payment on a cancelled or no-show booking",
};

export type Eligibility = "treatment" | "not_completed" | "fee_only" | "off_document";
export function classifyEligibility(a: { status: string; startsAt: string; hasFeeRecord: boolean }, nowIso: string): Eligibility {
  switch (a.status) {
    case "completed":
      return "treatment";
    case "cancelled":
    case "no_show":
      return a.hasFeeRecord ? "fee_only" : "off_document";
    case "confirmed":
      return a.startsAt > nowIso ? "off_document" : "not_completed";
    default:
      return "off_document";
  }
}
export type FeeReason = "late_cancellation_fee" | "no_show_fee" | "uncompleted_booking_payment" | "cancelled_booking_payment";

export type FeeSource = "settlement_quote" | "card_attempt" | "legacy_fee";
export type FeeCandidate = { source: FeeSource; cents: number | null; tax?: RecordedTax };

// Constraint: what may be asked of the client on an insured visit; a word means no amount may be shown.
export type InsurerHold = "waiting" | "unreadable";
export type ClientShare = number | InsurerHold;

export type DocumentVisitInput = {
  appointmentId: string;
  clientId: string;
  localDate: string;
  localTime: string;
  startsAt: string;
  serviceName: string | null;
  scheduledMinutes: number | null;
  practitionerId: string | null;
  practitionerName: string | null;
  feeCandidates: readonly FeeCandidate[];
  lines: readonly StatementMoneyLine[];
  partPaymentRecorded?: boolean;
  cardPending?: boolean;
  taxUnreadable?: boolean;
  eligibility?: "treatment" | "not_completed";
  clientPart?: ClientShare;
};

export type FeeItemInput = {
  appointmentId: string;
  clientId: string;
  localDate: string;
  startsAt: string;
  reason: FeeReason;
  feeCandidates: readonly FeeCandidate[];
  lines: readonly StatementMoneyLine[];
};

export type DocumentScope =
  | { kind: "month"; month: string }
  | { kind: "full_history" }
  | { kind: "range"; startLocal: string; endLocalInclusive: string }
  | { kind: "visits"; appointmentIds: readonly string[] };

export type DocumentIdentity = {
  studioName: string;
  legalEntityName: string | null;
  address: string | null;
  contactEmail: string | null;
  phone?: string | null;
  website?: string | null;
};

export type BuildDocumentInput = {
  studioId: string;
  identity: DocumentIdentity;
  client: { id: string; name: string; preferred_name?: string | null };
  scope: DocumentScope;
  currency: string;
  preparedOn: string;
  visits: readonly DocumentVisitInput[];
  feeItems?: readonly FeeItemInput[];
};

export type RecordedFee =
  | { state: "recorded"; cents: number; source: FeeSource; tax?: RecordedTax }
  | { state: "not_recorded"; ambiguous: boolean };

export type DocumentVisit = {
  appointmentId: string;
  localDate: string;
  localTime: string;
  startsAt: string;
  serviceName: string | null;
  scheduledMinutes: number | null;
  practitionerId: string | null;
  practitionerName: string | null;
  fee: RecordedFee;
  state: VisitState;
  reasons: UnknownReason[];
  flags: VisitFlag[];
  paidCents: number;
  refundedCents: number;
  waivedCents: number;
  owedCents: number | null;
  insurerHold?: InsurerHold;
  insurerCents?: number;
  lines: StatementMoneyLine[];
};

export type FeeItem = {
  appointmentId: string;
  localDate: string;
  startsAt: string;
  reason: FeeReason;
  fee: RecordedFee;
  state: "paid" | "settled" | "unconfirmed";
  paidCents: number;
  refundedCents: number;
  waivedCents: number;
  lines: StatementMoneyLine[];
};

export type NotCompletedRow = { appointmentId: string; localDate: string; localTime: string; serviceName: string | null; practitionerName: string | null };

export type BalanceDue =
  | { kind: "established"; cents: number }
  | { kind: "not_established"; because: "unknown_visits" | "unconfirmed_fee" | "fee_not_recorded" | "owed_amount_not_established" | "insurer_not_answered" | "insurance_not_read" };

export type StatementDocument = {
  studioId: string;
  identity: DocumentIdentity;
  client: { id: string; name: string };
  scope: DocumentScope;
  currency: string;
  preparedOn: string;
  attribution: string;
  visits: DocumentVisit[];
  feeItems: FeeItem[];
  notCompleted: NotCompletedRow[];
  totals: {
    visitCount: number;
    paidCents: number;
    treatmentPaidCents: number;
    feePaidCents: number;
    refundedCents: number;
    waivedCents: number;
    originalPaidCents: number;
    recordedFeeCents: number;
    feeTotalComplete: boolean;
    byState: Record<VisitState, number>;
  };
  awaiting: Array<{ appointmentId: string; localDate: string; reasons: UnknownReason[] }>;
  balanceDue: BalanceDue;
};

export type DocumentError =
  | "invalid_scope"
  | "reversed_range"
  | "empty_selection"
  | "unknown_visit"
  | "foreign_visit"
  | "invalid_date"
  | "invalid_currency"
  | "duplicate_appointment"
  | "orphan_uncompleted_payment";

export type BuildDocumentResult = { ok: true; document: StatementDocument } | { ok: false; error: DocumentError };

const LOCAL_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const YEAR_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function isLocalDate(v: unknown): v is string {
  if (typeof v !== "string" || !LOCAL_DATE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function formatLocalDate(localDate: string): string {
  if (!isLocalDate(localDate)) return localDate;
  return `${MONTH_ABBR[Number(localDate.slice(5, 7)) - 1]} ${Number(localDate.slice(8, 10))}, ${localDate.slice(0, 4)}`;
}

export function documentAttribution(studioName: string): string {
  return `Prepared by Hone for ${studioName}`;
}

const isCents = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

const FEE_PRIORITY: readonly FeeSource[] = ["settlement_quote", "card_attempt", "legacy_fee"];

export function resolveRecordedFee(candidates: readonly FeeCandidate[]): RecordedFee {
  for (const source of FEE_PRIORITY) {
    const recorded = candidates.filter((c) => c.source === source && isCents(c.cents));
    const amounts = [...new Set(recorded.map((c) => (c.tax ? c.tax.subtotalCents + c.tax.taxCents : (c.cents as number))))];
    if (amounts.length === 1) return { state: "recorded", cents: amounts[0], source, ...(recorded[0].tax ? { tax: recorded[0].tax } : {}) };
    if (amounts.length > 1) return { state: "not_recorded", ambiguous: true };
  }
  return { state: "not_recorded", ambiguous: false };
}

function sumKinds(lines: readonly StatementMoneyLine[], kinds: readonly StatementKind[]): number {
  let n = 0;
  for (const l of lines) if (kinds.includes(l.kind) && AMOUNT_KINDS.includes(l.kind) && isCents(l.cents)) n += l.cents;
  return n;
}
const REFUNDED_KINDS: readonly StatementKind[] = ["refunded_card_session", "refunded_card_fee", "refunded_partial"];

export function keptCents(d: Pick<DocumentVisit, "paidCents" | "lines">): number {
  return Math.max(0, d.paidCents - sumKinds([...d.lines], ["refunded_partial"]));
}

export function classifyVisit(v: DocumentVisitInput): DocumentVisit {
  const fee = resolveRecordedFee(v.feeCandidates);
  const lines = [...v.lines];
  const paid = sumKinds(lines, COLLECTED_KINDS);
  const refunded = sumKinds(lines, REFUNDED_KINDS);
  const waived = sumKinds(lines, ["waived"]);
  const has = (k: StatementKind) => lines.some((l) => l.kind === k);

  const uncertain: UnknownReason[] = [];
  if (has("unresolved") || v.cardPending === true) uncertain.push("payment_unresolved");
  if (has("other_currency")) uncertain.push("other_currency");
  if (has("unreadable") || v.taxUnreadable === true) uncertain.push("unreadable_record");
  const attestedOwes = has("still_owes_note") || v.partPaymentRecorded === true;
  const feeCents = fee.state === "recorded" ? fee.cents : null;
  const quoteRecorded = fee.state === "recorded" && fee.source === "settlement_quote";

  let state: VisitState;
  let reasons: UnknownReason[] = [];
  let owed: number | null = null;

  if (uncertain.length > 0) {
    state = "unknown";
    reasons = uncertain;
  } else if (paid > 0 || waived > 0 || refunded > 0) {
    const billed = has("bill_note");
    const reduced = billed ? lines.reduce((n, l) => n + (l.kind === "bill_note" && typeof l.reducedCents === "number" ? l.reducedCents : 0), 0) : 0;
    const refundedInBill = sumKinds(lines.filter((l) => l.preBill !== true), ["refunded_card_session"]);
    const retained = billed ? Math.max(0, paid + refundedInBill - reduced) : paid;
    const shortfall = feeCents === null ? 0 : feeCents - retained - waived;
    if (feeCents !== null && shortfall > 0) {
      if ((attestedOwes || billed) && quoteRecorded) {
        state = "confirmed_unpaid";
        owed = shortfall;
      } else {
        state = "unknown";
        reasons = [refunded > 0 ? "refund_credit_unverified" : "partial_payment_unverified"];
      }
    } else {
      state = paid > 0 ? "paid" : "adjusted";
    }
  } else if ((attestedOwes || has("bill_note")) && feeCents !== 0) {
    state = "confirmed_unpaid";
    owed = quoteRecorded && feeCents !== null && feeCents > 0 ? feeCents : null;
  } else if (feeCents === 0) {
    state = "no_charge";
  } else {
    state = "unknown";
    reasons = ["no_payment_record"];
  }

  let insurerCents = 0;
  const hold = state === "confirmed_unpaid" && typeof v.clientPart === "string" ? v.clientPart : null;
  if (hold) owed = null;
  else if (state === "confirmed_unpaid" && typeof v.clientPart === "number") {
    const shown = Math.min(owed ?? v.clientPart, v.clientPart);
    insurerCents = (owed ?? shown) - shown;
    owed = shown;
    if (owed === 0) { state = paid > 0 ? "paid" : "adjusted"; owed = null; }
  }

  const flags: VisitFlag[] = [];
  if (fee.state === "not_recorded") flags.push(fee.ambiguous ? "fee_ambiguous" : "fee_not_recorded");
  if (v.practitionerId === null) flags.push("practitioner_unattributed");
  if (v.serviceName === null || v.serviceName.trim() === "") flags.push("service_not_recorded");

  return {
    appointmentId: v.appointmentId,
    localDate: v.localDate,
    localTime: v.localTime,
    startsAt: v.startsAt,
    serviceName: v.serviceName && v.serviceName.trim() !== "" ? v.serviceName : null,
    scheduledMinutes: v.scheduledMinutes,
    practitionerId: v.practitionerId,
    practitionerName: v.practitionerName,
    fee,
    state,
    reasons,
    flags,
    paidCents: paid,
    refundedCents: refunded,
    waivedCents: waived,
    owedCents: owed,
    ...(hold ? { insurerHold: hold } : {}),
    ...(insurerCents > 0 ? { insurerCents } : {}),
    lines,
  };
}

export type SelectResult = { ok: true; visits: DocumentVisitInput[] } | { ok: false; error: DocumentError };

export function selectVisits(clientId: string, all: readonly DocumentVisitInput[], scope: DocumentScope): SelectResult {
  if (all.some((v) => v.clientId !== clientId)) return { ok: false, error: "foreign_visit" };
  const ordered = [...all].sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.appointmentId.localeCompare(b.appointmentId));
  switch (scope.kind) {
    case "full_history":
      return { ok: true, visits: dedupe(ordered) };
    case "month": {
      if (!YEAR_MONTH.test(scope.month)) return { ok: false, error: "invalid_scope" };
      return { ok: true, visits: dedupe(ordered.filter((v) => v.localDate.slice(0, 7) === scope.month)) };
    }
    case "range": {
      if (!isLocalDate(scope.startLocal) || !isLocalDate(scope.endLocalInclusive)) return { ok: false, error: "invalid_date" };
      if (scope.startLocal > scope.endLocalInclusive) return { ok: false, error: "reversed_range" };
      return { ok: true, visits: dedupe(ordered.filter((v) => v.localDate >= scope.startLocal && v.localDate <= scope.endLocalInclusive)) };
    }
    case "visits": {
      const ids = [...new Set(scope.appointmentIds)];
      if (ids.length === 0) return { ok: false, error: "empty_selection" };
      const byId = new Map(ordered.map((v) => [v.appointmentId, v]));
      if (ids.some((id) => !byId.has(id))) return { ok: false, error: "unknown_visit" };
      const picked = new Set(ids);
      return { ok: true, visits: dedupe(ordered.filter((v) => picked.has(v.appointmentId))) };
    }
    default:
      return { ok: false, error: "invalid_scope" };
  }
}

function dedupe(visits: readonly DocumentVisitInput[]): DocumentVisitInput[] {
  const seen = new Set<string>();
  const out: DocumentVisitInput[] = [];
  for (const v of visits) {
    if (seen.has(v.appointmentId)) continue;
    seen.add(v.appointmentId);
    out.push(v);
  }
  return out;
}

export function buildStatementDocument(input: BuildDocumentInput): BuildDocumentResult {
  if (!isLocalDate(input.preparedOn)) return { ok: false, error: "invalid_date" };
  if (typeof input.currency !== "string" || input.currency.trim() === "") return { ok: false, error: "invalid_currency" };
  const isNotCompleted = (v: DocumentVisitInput) => v.eligibility === "not_completed";
  const treatments = input.visits.filter((v) => !isNotCompleted(v));
  const feeInputs = input.feeItems ?? [];
  const seenIds = new Set<string>();
  for (const id of [...treatments.map((v) => v.appointmentId), ...feeInputs.map((f) => f.appointmentId)]) {
    if (seenIds.has(id)) return { ok: false, error: "duplicate_appointment" };
    seenIds.add(id);
  }
  const seenNc = new Set<string>();
  for (const v of input.visits.filter(isNotCompleted)) {
    if (seenNc.has(v.appointmentId) || treatments.some((t) => t.appointmentId === v.appointmentId)) return { ok: false, error: "duplicate_appointment" };
    seenNc.add(v.appointmentId);
    const pay = feeInputs.find((f) => f.appointmentId === v.appointmentId);
    if (pay && pay.reason !== "uncompleted_booking_payment") return { ok: false, error: "duplicate_appointment" };
  }
  if (feeInputs.some((f) => f.reason === "uncompleted_booking_payment" && !seenNc.has(f.appointmentId))) return { ok: false, error: "orphan_uncompleted_payment" };
  const picked = selectVisits(input.client.id, treatments, input.scope);
  if (!picked.ok) return picked;
  if (feeInputs.some((f) => f.clientId !== input.client.id)) return { ok: false, error: "foreign_visit" };
  if (input.visits.some((v) => v.clientId !== input.client.id)) return { ok: false, error: "foreign_visit" };

  const visits = picked.visits.map(classifyVisit);
  const sc = input.scope;
  const inScope = (d: string) =>
    sc.kind === "full_history" || (sc.kind === "month" && d.slice(0, 7) === sc.month) || (sc.kind === "range" && d >= sc.startLocal && d <= sc.endLocalInclusive);
  const feeItems: FeeItem[] = [];
  const seenFee = new Set<string>();
  for (const f of [...feeInputs].sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.appointmentId.localeCompare(b.appointmentId))) {
    if (seenFee.has(f.appointmentId) || !inScope(f.localDate)) continue;
    seenFee.add(f.appointmentId);
    const lines = [...f.lines];
    const paidFee = sumKinds(lines, COLLECTED_KINDS);
    const refundedFee = sumKinds(lines, REFUNDED_KINDS);
    const waivedFee = sumKinds(lines, ["waived"]);
    const feeRec = resolveRecordedFee(f.feeCandidates);
    const uncertainLine = lines.some((l) => l.kind === "unresolved" || l.kind === "other_currency" || l.kind === "unreadable");
    const short = feeRec.state === "recorded" && paidFee + waivedFee + refundedFee < feeRec.cents;
    const state: FeeItem["state"] = uncertainLine || short ? "unconfirmed" : paidFee > 0 ? "paid" : waivedFee + refundedFee > 0 ? "settled" : "unconfirmed";
    feeItems.push({
      appointmentId: f.appointmentId,
      localDate: f.localDate,
      startsAt: f.startsAt,
      reason: f.reason,
      fee: feeRec,
      state,
      paidCents: paidFee,
      refundedCents: refundedFee,
      waivedCents: waivedFee,
      lines,
    });
  }
  const notCompleted: NotCompletedRow[] =
    sc.kind === "full_history"
      ? input.visits
          .filter(isNotCompleted)
          .sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.appointmentId.localeCompare(b.appointmentId))
          .map((v) => ({ appointmentId: v.appointmentId, localDate: v.localDate, localTime: v.localTime, serviceName: v.serviceName, practitionerName: v.practitionerName }))
      : [];
  const byState = Object.fromEntries(VISIT_STATES.map((s) => [s, 0])) as Record<VisitState, number>;
  let paid = 0;
  let refunded = 0;
  let waived = 0;
  let recordedFee = 0;
  let feeComplete = true;
  const awaiting: StatementDocument["awaiting"] = [];
  for (const v of visits) {
    byState[v.state] += 1;
    paid += v.paidCents;
    refunded += v.refundedCents;
    waived += v.waivedCents;
    if (v.fee.state === "recorded") recordedFee += v.fee.cents;
    else feeComplete = false;
    if (v.state === "unknown") awaiting.push({ appointmentId: v.appointmentId, localDate: v.localDate, reasons: v.reasons });
  }

  for (const f of feeItems) {
    if (f.reason !== "late_cancellation_fee" && f.reason !== "no_show_fee") continue;
    if (f.fee.state === "recorded") recordedFee += f.fee.cents;
    else feeComplete = false;
  }
  const feePaid = feeItems.reduce((n, f) => n + f.paidCents, 0);
  paid += feePaid;
  refunded += feeItems.reduce((n, f) => n + f.refundedCents, 0);
  waived += feeItems.reduce((n, f) => n + f.waivedCents, 0);
  let balanceDue: BalanceDue;
  if (byState.unknown > 0) balanceDue = { kind: "not_established", because: "unknown_visits" };
  else if (feeItems.some((f) => f.state === "unconfirmed")) balanceDue = { kind: "not_established", because: "unconfirmed_fee" };
  else if (!feeComplete) balanceDue = { kind: "not_established", because: "fee_not_recorded" };
  else if (visits.some((v) => v.insurerHold === "unreadable")) balanceDue = { kind: "not_established", because: "insurance_not_read" };
  else if (visits.some((v) => v.insurerHold)) balanceDue = { kind: "not_established", because: "insurer_not_answered" };
  else if (visits.some((v) => v.state === "confirmed_unpaid" && v.owedCents === null)) balanceDue = { kind: "not_established", because: "owed_amount_not_established" };
  else balanceDue = { kind: "established", cents: visits.reduce((n, v) => n + (v.owedCents ?? 0), 0) };

  return {
    ok: true,
    document: {
      studioId: input.studioId,
      identity: input.identity,
      client: { id: input.client.id, name: clientDisplayName(input.client) },
      scope: input.scope,
      currency: input.currency.toLowerCase(),
      preparedOn: input.preparedOn,
      attribution: documentAttribution(input.identity.studioName),
      visits,
      feeItems,
      notCompleted,
      totals: {
        visitCount: visits.length,
        paidCents: paid,
        treatmentPaidCents: paid - feePaid,
        feePaidCents: feePaid,
        refundedCents: refunded,
        waivedCents: waived,
        originalPaidCents: paid + refunded - visits.reduce((n, v) => n + sumKinds(v.lines, ["refunded_partial"]), 0) - feeItems.reduce((n, f) => n + sumKinds(f.lines, ["refunded_partial"]), 0),
        recordedFeeCents: recordedFee,
        feeTotalComplete: feeComplete,
        byState,
      },
      awaiting,
      balanceDue,
    },
  };
}

export type BalanceBreakdown = { tax: RecordedTax; settledCents: number };

export function balanceBreakdown(visits: readonly DocumentVisit[]): BalanceBreakdown | null {
  const byLabel = new Map<string, number>();
  let subtotalCents = 0;
  let taxCents = 0;
  let settledCents = 0;
  for (const v of visits) {
    if (v.owedCents === null || v.owedCents <= 0 || v.fee.state !== "recorded") continue;
    // Constraint: an insurer's part is neither paid nor owed by the client, so no breakdown can add up.
    if (v.insurerCents) return null;
    subtotalCents += v.fee.tax ? v.fee.tax.subtotalCents : v.fee.cents;
    taxCents += v.fee.tax?.taxCents ?? 0;
    settledCents += v.fee.cents - v.owedCents;
    for (const l of v.fee.tax?.lines ?? []) byLabel.set(l.label, (byLabel.get(l.label) ?? 0) + l.taxCents);
  }
  if (taxCents === 0) return null;
  return { tax: { subtotalCents, taxCents, lines: [...byLabel].map(([label, cents]) => ({ label, taxCents: cents })) }, settledCents };
}

export function visitCountPhrase(n: number): string {
  return `${n} visit${n === 1 ? "" : "s"}`;
}

export type CollectedFigures = { grossCents: number; refundedCents: number; netCents: number };

function grossCollectedCents(item: { paidCents: number; refundedCents: number; lines: readonly StatementMoneyLine[] }): number {
  return item.paidCents + item.refundedCents - sumKinds(item.lines, ["refunded_partial"]);
}

export function collectedFigures(doc: Pick<StatementDocument, "totals" | "visits"> & Partial<Pick<StatementDocument, "feeItems">>): CollectedFigures {
  const grossCents = doc.totals.paidCents + doc.totals.refundedCents - partialRefundedCents(doc);
  return { grossCents, refundedCents: doc.totals.refundedCents, netCents: grossCents - doc.totals.refundedCents };
}

export function awaitingSummary(doc: Pick<StatementDocument, "awaiting">): string | null {
  return doc.awaiting.length > 0 ? `${visitCountPhrase(doc.awaiting.length)} awaiting payment confirmation` : null;
}

export function paidSummaryLine(doc: StatementDocument, fmt: (cents: number) => string): string {
  const c = collectedFigures(doc);
  const parts = [`Gross collected ${fmt(c.grossCents)}`, `Refunded ${fmt(c.refundedCents)}`, `Net collected ${fmt(c.netCents)}`];
  const awaiting = awaitingSummary(doc);
  if (awaiting) parts.push(awaiting);
  return parts.join(" · ");
}

export function feeBasisLabel(fee: RecordedFee): string | null {
  return fee.state === "recorded" ? FEE_BASIS_LABEL[fee.source] : null;
}

export function awaitingVisitLine(visit: DocumentVisit, fmt: (cents: number) => string): string {
  const fee = visit.fee.state === "recorded" ? `${fmt(visit.fee.cents)} ${FEE_BASIS_LABEL[visit.fee.source].toLowerCase()}` : FEE_NOT_RECORDED_COPY;
  const why = visit.reasons.map((r) => UNKNOWN_REASON_COPY[r]).join("; ");
  return `${formatLocalDate(visit.localDate)} · ${fee} · ${why}`;
}

type Cell = string | number | null;

function pickFee(f: RecordedFee) {
  return f.state === "recorded"
    ? { state: "recorded" as const, cents: f.cents, source: f.source }
    : { state: "not_recorded" as const, cents: null, source: null };
}

function pickScope(sc: DocumentScope) {
  switch (sc.kind) {
    case "month":
      return { kind: "month" as const, month: sc.month };
    case "range":
      return { kind: "range" as const, startLocal: sc.startLocal, endLocalInclusive: sc.endLocalInclusive };
    case "visits":
      return { kind: "visits" as const, visitCount: new Set(sc.appointmentIds).size };
    default:
      return { kind: "full_history" as const };
  }
}

export function toSnapshot(doc: StatementDocument) {
  return {
    snapshot_version: 1 as const,
    preparedOn: doc.preparedOn,
    currency: doc.currency,
    attribution: doc.attribution,
    identity: {
      studioName: doc.identity.studioName,
      legalEntityName: doc.identity.legalEntityName,
      address: doc.identity.address,
      contactEmail: doc.identity.contactEmail,
      phone: doc.identity.phone ?? null,
      website: doc.identity.website ?? null,
    },
    client: { name: doc.client.name },
    scope: pickScope(doc.scope),
    visits: doc.visits.map((v) => ({
      localDate: v.localDate,
      localTime: v.localTime,
      serviceName: v.serviceName,
      practitionerName: v.practitionerName,
      fee: pickFee(v.fee),
      state: v.state,
      reasons: [...v.reasons],
      paidCents: v.paidCents,
      refundedCents: v.refundedCents,
      waivedCents: v.waivedCents,
      owedCents: v.owedCents,
    })),
    lineItems: doc.feeItems.map((f) => ({ localDate: f.localDate, reason: f.reason, fee: pickFee(f.fee), state: f.state, paidCents: f.paidCents, refundedCents: f.refundedCents, waivedCents: f.waivedCents })),
    notCompleted: doc.notCompleted.map((r) => ({ localDate: r.localDate, localTime: r.localTime, serviceName: r.serviceName, practitionerName: r.practitionerName })),
    totals: {
      visitCount: doc.totals.visitCount,
      paidCents: doc.totals.paidCents,
      treatmentPaidCents: doc.totals.treatmentPaidCents,
      feePaidCents: doc.totals.feePaidCents,
      refundedCents: doc.totals.refundedCents,
      waivedCents: doc.totals.waivedCents,
      originalPaidCents: doc.totals.originalPaidCents,
      recordedFeeCents: doc.totals.recordedFeeCents,
      feeTotalComplete: doc.totals.feeTotalComplete,
    },
    balance: doc.balanceDue.kind === "established" ? { kind: "established" as const, cents: doc.balanceDue.cents, because: null } : { kind: "not_established" as const, cents: null, because: doc.balanceDue.because },
  };
}

export function toIssueSnapshot(doc: StatementDocument) {
  const body = toSnapshot(doc);
  return { snapshot_version: body.snapshot_version, preparedOn: body.preparedOn, currency: body.currency, attribution: body.attribution, identity: body.identity, client: { id: doc.client.id, name: body.client.name }, scope: body.scope, visits: body.visits, lineItems: body.lineItems, totals: body.totals, balance: body.balance };
}

export const CSV_COLUMNS = ["row_type", "date", "time", "service", "practitioner", "fee_state", "fee_cents", "state", "reasons", "paid_cents", "refunded_cents", "waived_cents", "owed_cents"] as const;
export const CSV_COLUMNS_V2 = CSV_COLUMNS.map((c) => (c === "paid_cents" ? "gross_collected_cents" : c));
export const CSV_TAX_COLUMNS_V2 = ["service_subtotal", "tax", "tax_detail"] as const;

export function toCsvRows(doc: StatementDocument, collected: "paid" | "gross" = "paid"): Cell[][] {
  const amount = (x: { paidCents: number; refundedCents: number; lines: readonly StatementMoneyLine[] }) => (collected === "gross" ? grossCollectedCents(x) : x.paidCents);
  const rows: Cell[][] = [collected === "gross" ? [...CSV_COLUMNS_V2] : [...CSV_COLUMNS]];
  for (const v of doc.visits) {
    const f = pickFee(v.fee);
    rows.push(["visit", v.localDate, v.localTime, v.serviceName, v.practitionerName, f.state, f.cents, v.state, v.reasons.join("|"), amount(v), v.refundedCents, v.waivedCents, v.owedCents]);
  }
  for (const i of doc.feeItems) {
    const f = pickFee(i.fee);
    rows.push([i.reason, i.localDate, null, null, null, f.state, f.cents, i.state, "", amount(i), i.refundedCents, i.waivedCents, null]);
  }
  for (const r of doc.notCompleted) rows.push(["not_completed", r.localDate, r.localTime, r.serviceName, r.practitionerName, null, null, "not_completed", "", null, null, null, null]);
  return rows;
}

export function partialRefundedCents(doc: Pick<StatementDocument, "visits"> & Partial<Pick<StatementDocument, "feeItems">>): number {
  let n = 0;
  for (const v of doc.visits) n += sumKinds(v.lines, ["refunded_partial"]);
  for (const f of doc.feeItems ?? []) n += sumKinds(f.lines, ["refunded_partial"]);
  return n;
}

export function refundPendingCents(doc: Pick<StatementDocument, "visits"> & Partial<Pick<StatementDocument, "feeItems">>): number {
  let n = 0;
  for (const v of doc.visits) for (const l of v.lines) if (l.kind === "unresolved" && typeof l.pendingCents === "number") n += l.pendingCents;
  for (const f of doc.feeItems ?? []) for (const l of f.lines) if (l.kind === "unresolved" && typeof l.pendingCents === "number") n += l.pendingCents;
  return n;
}
