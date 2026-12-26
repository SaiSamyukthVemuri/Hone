export type { RecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import { collectedMoneyLines, type CollectedMoneyRow } from "@/lib/finance/collected-money-lines";

export type StatementAppointment = {
  id: string;
  practitionerId: string | null;
  startsAt: string;
};

export type MoneyVia = "card" | "cash" | "e_transfer" | "other";
export type RefundOf = "fee" | "treatment";

// Constraint: a platform fee is never part of what the client paid.
// Constraint: null = not compared with Stripe yet, so what was returned is unknown. It is never shown as zero.
export type StatementPlatformFee = { cents: number; returnedCents: number | null; returnedForDisputesCents: number | null };

export type StatementCardRow = CollectedMoneyRow & { appointmentId: string; platformFee?: StatementPlatformFee; inBill?: boolean; reference?: string | null; refundReference?: string | null };

export type StatementSettlementRow = {
  appointmentId: string;
  method: string;
  amountCents: number | null;
  currency: string | null;
  reducedCents?: number;
  pendingCents?: number;
  unconfirmedCents?: number;
  reference?: string | null;
  via?: MoneyVia;
  refundOf?: RefundOf;
};

export type StatementLegacyFeeRow = {
  appointmentId: string;
  status: string | null;
  amountCents: number | null;
  currency: string | null;
  stripeLivemode: boolean | null;
};

export type StatementKind =
  | "collected_card_session"
  | "collected_card_fee"
  | "collected_cash"
  | "collected_e_transfer"
  | "collected_other_external"
  | "refunded_card_session"
  | "refunded_card_fee"
  | "refunded_partial"
  | "waived"
  | "bill_note"
  | "still_owes_note"
  | "unresolved"
  | "other_currency"
  | "excluded"
  | "unreadable";

export const STATEMENT_KINDS: readonly StatementKind[] = [
  "collected_card_session",
  "collected_card_fee",
  "collected_cash",
  "collected_e_transfer",
  "collected_other_external",
  "refunded_card_session",
  "refunded_card_fee",
  "refunded_partial",
  "waived",
  "bill_note",
  "still_owes_note",
  "unresolved",
  "other_currency",
  "excluded",
  "unreadable",
];

export const COLLECTED_KINDS: readonly StatementKind[] = [
  "collected_card_session",
  "collected_card_fee",
  "collected_cash",
  "collected_e_transfer",
  "collected_other_external",
];
export const ADJUSTMENT_KINDS: readonly StatementKind[] = ["refunded_card_session", "refunded_card_fee", "refunded_partial", "waived"];

export type KindTotal = { count: number; cents: number };
export type StatementBucket = {
  kinds: Record<StatementKind, KindTotal>;
  collectedCents: number;
  rows: number;
};

export type StatementMoneyLine = {
  kind: StatementKind; cents: number | null; source: "card" | "settlement" | "legacy_fee";
  preBill?: boolean;
  reducedCents?: number;
  pendingCents?: number;
  unconfirmedCents?: number;
  reference?: string;
  refundReference?: string;
  via?: MoneyVia;
  platformFee?: StatementPlatformFee;
  refundOf?: RefundOf;
};
export type StatementVisit = {
  appointmentId: string;
  startsAt: string;
  practitionerId: string | null;
  lines: StatementMoneyLine[];
};

export type Statement = {
  currency: string;
  all: StatementBucket;
  byPractitioner: Array<{ practitionerId: string | null; bucket: StatementBucket }>;
  visits: StatementVisit[];
  reconciliation: { rowsIn: number; rowsClassified: number; rowsWithoutAppointment: number };
};

function emptyBucket(): StatementBucket {
  const kinds = {} as Record<StatementKind, KindTotal>;
  for (const k of STATEMENT_KINDS) kinds[k] = { count: 0, cents: 0 };
  return { kinds, collectedCents: 0, rows: 0 };
}

export const AMOUNT_KINDS: readonly StatementKind[] = [...COLLECTED_KINDS, ...ADJUSTMENT_KINDS];

function put(b: StatementBucket, kind: StatementKind, cents: number | null): void {
  b.kinds[kind].count += 1;
  if (AMOUNT_KINDS.includes(kind) && typeof cents === "number" && Number.isInteger(cents) && cents > 0) b.kinds[kind].cents += cents;
  b.rows += 1;
  if (COLLECTED_KINDS.includes(kind) && typeof cents === "number" && Number.isInteger(cents) && cents > 0) b.collectedCents += cents;
}

const FEE_REASONS = new Set(["no_show_fee", "late_cancellation_fee"]);

export function classifyCardRow(row: CollectedMoneyRow, studioCurrency: string): { kind: StatementKind; cents: number | null } {
  const isSession = row.chargeReason === "session_payment";
  const isFee = row.chargeReason !== null && FEE_REASONS.has(row.chargeReason);
  if (!isSession && !isFee) return { kind: "excluded", cents: null };
  const lines = collectedMoneyLines([row], studioCurrency);
  const line = isSession ? lines.sessionPayments : lines.cancellationNoShowFees;
  if (line.excluded > 0) return { kind: "excluded", cents: null };
  if (line.otherCurrency.count > 0) return { kind: "other_currency", cents: null };
  if (line.unresolved.count > 0) return { kind: "unresolved", cents: line.unresolved.cents };
  if (line.refundedCents > 0) return { kind: isSession ? "refunded_card_session" : "refunded_card_fee", cents: line.refundedCents };
  return { kind: isSession ? "collected_card_session" : "collected_card_fee", cents: line.collectedCents };
}

export function cardPaymentPending(row: CollectedMoneyRow): boolean {
  return row.chargeReason === "session_payment" && row.status === "pending_stripe" && row.stripeLivemode === true;
}

const METHOD_KIND: Record<string, StatementKind> = {
  paid_cash: "collected_cash",
  paid_e_transfer: "collected_e_transfer",
  paid_other_external: "collected_other_external",
  waived: "waived",
  still_owes: "still_owes_note",
  bill_total: "bill_note",
  partial_refund: "refunded_partial",
  refund_in_flight: "unresolved",
};

export function classifySettlementRow(row: StatementSettlementRow, studioCurrency: string): { kind: StatementKind; cents: number | null } {
  const kind = METHOD_KIND[row.method];
  if (!kind) return { kind: "unreadable", cents: null };
  if (kind === "still_owes_note" || kind === "bill_note" || kind === "unresolved") return { kind, cents: null };
  const a = row.amountCents;
  if (typeof a !== "number" || !Number.isInteger(a) || a < 0) return { kind: "unreadable", cents: null };
  if (row.currency && row.currency.toLowerCase() !== studioCurrency.toLowerCase()) return { kind: "other_currency", cents: null };
  return { kind, cents: a };
}

export function classifyLegacyFeeRow(row: StatementLegacyFeeRow, studioCurrency: string): { kind: StatementKind; cents: number | null } {
  if (row.status !== "succeeded" || row.stripeLivemode !== true) return { kind: "excluded", cents: null };
  const a = row.amountCents;
  if (typeof a !== "number" || !Number.isInteger(a) || a < 0) return { kind: "unresolved", cents: null };
  if (!row.currency || row.currency.toLowerCase() !== studioCurrency.toLowerCase()) return { kind: "other_currency", cents: null };
  return { kind: "unresolved", cents: a };
}

export type TreatmentMoney = { keptCents: number | null; refundedCents: number; feeRefundedCents: number };

// Constraint: a refund nobody can place beside both a fee and a treatment leaves keptCents null.
export function treatmentMoney(lines: readonly Pick<StatementMoneyLine, "kind" | "cents" | "refundOf">[]): TreatmentMoney {
  const sum = (match: (l: Pick<StatementMoneyLine, "kind" | "refundOf">) => boolean) =>
    lines.reduce((n, l) => (match(l) && typeof l.cents === "number" && Number.isInteger(l.cents) && l.cents > 0 ? n + l.cents : n), 0);
  const isFee = (k: StatementKind) => k === "collected_card_fee" || k === "refunded_card_fee";
  const hasFee = lines.some((l) => isFee(l.kind));
  const hasTreatment = lines.some((l) => l.kind === "refunded_card_session" || (COLLECTED_KINDS.includes(l.kind) && !isFee(l.kind)));
  const unplaced = sum((l) => l.kind === "refunded_partial" && l.refundOf === undefined);
  const partOf = (of: RefundOf) => sum((l) => l.kind === "refunded_partial" && l.refundOf === of);
  const treatmentPart = partOf("treatment") + (hasFee ? 0 : unplaced);
  const known = unplaced === 0 || !(hasFee && hasTreatment);
  return {
    keptCents: known ? sum((l) => COLLECTED_KINDS.includes(l.kind) && !isFee(l.kind)) - treatmentPart : null,
    refundedCents: sum((l) => l.kind === "refunded_card_session") + treatmentPart,
    feeRefundedCents: sum((l) => l.kind === "refunded_card_fee") + partOf("fee") + (hasFee && !hasTreatment ? unplaced : 0),
  };
}

// Constraint: a treatment refunded in full beside a fee is not a paid visit, in Books and in analytics.
export function onlyFeeLeft(lines: Parameters<typeof treatmentMoney>[0]): boolean {
  const { keptCents, refundedCents } = treatmentMoney(lines);
  return lines.some((l) => l.kind === "collected_card_fee" || l.kind === "refunded_card_fee") && keptCents !== null && keptCents <= 0 && refundedCents > 0;
}

export function buildStatement(input: {
  studioCurrency: string;
  appointments: readonly StatementAppointment[];
  cardRows: readonly StatementCardRow[];
  settlementRows: readonly StatementSettlementRow[];
  legacyFeeRows: readonly StatementLegacyFeeRow[];
}): Statement {
  const apptById = new Map(input.appointments.map((a) => [a.id, a]));
  const all = emptyBucket();
  const per = new Map<string | null, StatementBucket>();
  const visitMap = new Map<string, StatementVisit>();
  let rowsIn = 0;
  let rowsWithoutAppointment = 0;

  const place = (
    appointmentId: string,
    source: StatementMoneyLine["source"],
    c: { kind: StatementKind; cents: number | null },
    extra?: { reducedCents?: number; pendingCents?: number; unconfirmedCents?: number; preBill?: boolean; reference?: string | null; refundReference?: string | null; via?: MoneyVia; platformFee?: StatementPlatformFee; refundOf?: RefundOf },
  ): void => {
    rowsIn += 1;
    const appt = apptById.get(appointmentId);
    if (!appt) rowsWithoutAppointment += 1;
    const pid = appt ? appt.practitionerId : null;
    put(all, c.kind, c.cents);
    let b = per.get(pid);
    if (!b) per.set(pid, (b = emptyBucket()));
    put(b, c.kind, c.cents);
    if (appt) {
      let v = visitMap.get(appt.id);
      if (!v) visitMap.set(appt.id, (v = { appointmentId: appt.id, startsAt: appt.startsAt, practitionerId: pid, lines: [] }));
      v.lines.push({ kind: c.kind, cents: AMOUNT_KINDS.includes(c.kind) ? c.cents : null, source, ...(extra?.preBill ? { preBill: true } : {}), ...(c.kind === "bill_note" && extra?.reducedCents ? { reducedCents: extra.reducedCents } : {}), ...(c.kind === "unresolved" && extra?.pendingCents ? { pendingCents: extra.pendingCents } : {}), ...(c.kind === "still_owes_note" && extra?.unconfirmedCents ? { unconfirmedCents: extra.unconfirmedCents } : {}), ...(extra?.reference ? { reference: extra.reference } : {}), ...(extra?.refundReference ? { refundReference: extra.refundReference } : {}), ...(extra?.via ? { via: extra.via } : {}), ...(extra?.platformFee ? { platformFee: extra.platformFee } : {}), ...(c.kind === "refunded_partial" && extra?.refundOf ? { refundOf: extra.refundOf } : {}) });
    }
  };

  for (const r of input.cardRows) place(r.appointmentId, "card", classifyCardRow(r, input.studioCurrency), { preBill: r.inBill === false, reference: r.reference, refundReference: r.refundReference, platformFee: r.platformFee });
  for (const r of input.settlementRows) place(r.appointmentId, "settlement", classifySettlementRow(r, input.studioCurrency), { reducedCents: r.reducedCents, pendingCents: r.pendingCents, unconfirmedCents: r.unconfirmedCents, reference: r.reference, via: r.via, refundOf: r.refundOf });
  for (const r of input.legacyFeeRows) place(r.appointmentId, "legacy_fee", classifyLegacyFeeRow(r, input.studioCurrency));

  const byPractitioner = [...per.entries()]
    .map(([practitionerId, bucket]) => ({ practitionerId, bucket }))
    .sort((x, y) => {
      if (x.practitionerId === null) return 1;
      if (y.practitionerId === null) return -1;
      return x.practitionerId.localeCompare(y.practitionerId);
    });

  const rowsClassified = STATEMENT_KINDS.reduce((n, k) => n + all.kinds[k].count, 0);
  const visits = [...visitMap.values()].sort((x, y) => x.startsAt.localeCompare(y.startsAt) || x.appointmentId.localeCompare(y.appointmentId));
  return {
    currency: input.studioCurrency,
    all,
    byPractitioner,
    visits,
    reconciliation: { rowsIn, rowsClassified, rowsWithoutAppointment },
  };
}
