import { localDateString, localTimeString } from "@/lib/booking/tz";
import {
  AMOUNT_KINDS,
  COLLECTED_KINDS,
  buildStatement,
  cardPaymentPending,
  classifyCardRow,
  classifyLegacyFeeRow,
  classifySettlementRow,
  type RecordedTax,
  type Statement,
  type StatementCardRow,
  type StatementLegacyFeeRow,
  type StatementMoneyLine,
  type StatementSettlementRow,
} from "@/lib/finance/statement";
import {
  classifyEligibility,
  type DocumentVisitInput,
  type FeeCandidate,
  type FeeItemInput,
  type FeeReason,
} from "@/lib/finance/statement-document";

const FEE_REASONS: readonly FeeReason[] = ["no_show_fee", "late_cancellation_fee"];

export type AssembleAppointment = {
  id: string;
  clientId: string;
  startsAt: string;
  status: string;
  practitionerId: string | null;
  serviceId: string | null;
  durationMinutes: number | null;
};
// Constraint: quotedTax null means tax was recorded but could not be read, so the fee is not established.
export type AssembleSettlementRow = StatementSettlementRow & { quotedAmountCents: number | null; quotedTax?: RecordedTax | null };

export type AssembleInput = {
  studioCurrency: string;
  timezone: string;
  nowIso: string;
  appointments: readonly AssembleAppointment[];
  cardRows: readonly StatementCardRow[];
  settlementRows: readonly AssembleSettlementRow[];
  legacyFeeRows: readonly StatementLegacyFeeRow[];
  serviceNames: ReadonlyMap<string, string>;
  practitionerNames: ReadonlyMap<string, string>;
};

export type AssembleResult = {
  visits: DocumentVisitInput[];
  feeItems: FeeItemInput[];
  statement: Statement;
  offDocumentWithMoney: number;
  offDocumentCollectedCents: number;
};

const isCents = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const sameCurrency = (c: string | null, studio: string) => typeof c === "string" && c.toLowerCase() === studio.toLowerCase();

export function assembleClientInputs(input: AssembleInput): AssembleResult {
  const statement = buildStatement({
    studioCurrency: input.studioCurrency,
    appointments: input.appointments.map((a) => ({ id: a.id, practitionerId: a.practitionerId, startsAt: a.startsAt })),
    cardRows: [...input.cardRows],
    settlementRows: [...input.settlementRows],
    legacyFeeRows: [...input.legacyFeeRows],
  });
  const linesByAppt = new Map<string, StatementMoneyLine[]>();
  for (const v of statement.visits) linesByAppt.set(v.appointmentId, v.lines);

  const cardsBy = group(input.cardRows, (r) => r.appointmentId);
  const settlementsBy = group(input.settlementRows, (r) => r.appointmentId);
  const legacyBy = group(input.legacyFeeRows, (r) => r.appointmentId);

  const visits: DocumentVisitInput[] = [];
  const feeItems: FeeItemInput[] = [];
  let offDocumentWithMoney = 0;
  let offDocumentCollectedCents = 0;

  for (const a of input.appointments) {
    const lines = linesByAppt.get(a.id) ?? [];
    const cards = cardsBy.get(a.id) ?? [];
    const settlements = settlementsBy.get(a.id) ?? [];
    const legacy = legacyBy.get(a.id) ?? [];
    const hasMoney = lines.some((l) => l.kind !== "excluded");
    const eligibility = classifyEligibility({ status: a.status, startsAt: a.startsAt, hasFeeRecord: hasMoney }, input.nowIso);
    if (eligibility === "off_document") {
      if (hasMoney) {
        offDocumentWithMoney += 1;
        for (const l of lines) if (COLLECTED_KINDS.includes(l.kind) && typeof l.cents === "number") offDocumentCollectedCents += l.cents;
      }
      continue;
    }

    const realCards = cards.filter((c) => classifyCardRow(c, input.studioCurrency).kind !== "excluded");
    const realLegacy = legacy.filter((l) => classifyLegacyFeeRow(l, input.studioCurrency).kind !== "excluded");
    const soleCard = realCards.length === 1 && settlements.length === 0 && realLegacy.length === 0;
    const candidates: FeeCandidate[] = [];
    for (const s of settlements) if (!s.currency || sameCurrency(s.currency, input.studioCurrency)) candidates.push({ source: "settlement_quote", cents: isCents(s.quotedAmountCents) && s.quotedTax !== null ? s.quotedAmountCents : null, ...(s.quotedTax ? { tax: s.quotedTax } : {}) });
    for (const c of realCards) {
      if (!sameCurrency(c.currency, input.studioCurrency)) continue;
      const isFee = FEE_REASONS.includes(c.chargeReason as FeeReason);
      if (isFee || (c.chargeReason === "session_payment" && soleCard)) candidates.push({ source: "card_attempt", cents: isCents(c.amountCents) ? c.amountCents : null });
    }
    for (const l of realLegacy) if (sameCurrency(l.currency, input.studioCurrency)) candidates.push({ source: "legacy_fee", cents: isCents(l.amountCents) ? l.amountCents : null });

    const partPaymentRecorded = settlements.some((s) => isCents(s.quotedAmountCents) && COLLECTED_KINDS.includes(classifySettlementRow(s, input.studioCurrency).kind));
    const cardPending = cards.some(cardPaymentPending);
    const taxUnreadable = settlements.some((s) => s.quotedTax === null);
    const start = new Date(a.startsAt);
    const localDate = localDateString(start, input.timezone);

    if (eligibility === "fee_only") {
      const cardReason = realCards.map((c) => c.chargeReason).find((r) => FEE_REASONS.includes(r as FeeReason)) as FeeReason | undefined;
      const isFee = cardReason !== undefined || realLegacy.length > 0;
      const reason: FeeReason = cardReason ?? (isFee ? (a.status === "no_show" ? "no_show_fee" : "late_cancellation_fee") : "cancelled_booking_payment");
      feeItems.push({ appointmentId: a.id, clientId: a.clientId, localDate, startsAt: a.startsAt, reason, feeCandidates: candidates, lines });
      continue;
    }

    if (eligibility === "not_completed" && hasMoney) {
      feeItems.push({ appointmentId: a.id, clientId: a.clientId, localDate, startsAt: a.startsAt, reason: "uncompleted_booking_payment", feeCandidates: [], lines });
    }

    visits.push({
      appointmentId: a.id,
      clientId: a.clientId,
      localDate,
      localTime: localTimeString(start, input.timezone),
      startsAt: a.startsAt,
      serviceName: a.serviceId ? input.serviceNames.get(a.serviceId) ?? null : null,
      scheduledMinutes: a.durationMinutes,
      practitionerId: a.practitionerId,
      practitionerName: a.practitionerId ? input.practitionerNames.get(a.practitionerId) ?? null : null,
      feeCandidates: candidates,
      lines,
      ...(partPaymentRecorded ? { partPaymentRecorded } : {}),
      ...(cardPending ? { cardPending } : {}),
      ...(taxUnreadable ? { taxUnreadable } : {}),
      eligibility,
    });
  }
  return { visits, feeItems, statement, offDocumentWithMoney, offDocumentCollectedCents };
}

function group<T>(rows: readonly T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const l = m.get(k);
    if (l) l.push(r);
    else m.set(k, [r]);
  }
  return m;
}

export function statementCollectedCents(statement: Statement): number {
  const k = statement.all.kinds;
  return (["collected_card_session", "collected_card_fee", "collected_cash", "collected_e_transfer", "collected_other_external"] as const).reduce(
    (n, kind) => n + (AMOUNT_KINDS.includes(kind) ? k[kind].cents : 0),
    0,
  );
}
