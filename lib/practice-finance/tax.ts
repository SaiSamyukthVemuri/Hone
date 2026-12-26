export type VisitTaxEvidence = {
  readonly taxedAmountCents: number;
  readonly taxCents: number;
  readonly untaxedRows: number;
  readonly untaxedCardCents: number;
  readonly refundedCents: number;
  readonly reversedTaxCents: number;
  readonly refundsWithoutReversal: number;
};

export const NO_TAX_EVIDENCE: VisitTaxEvidence = { taxedAmountCents: 0, taxCents: 0, untaxedRows: 0, untaxedCardCents: 0, refundedCents: 0, reversedTaxCents: 0, refundsWithoutReversal: 0 };

export type VisitMoney = {
  readonly grossCollectedCents: number;
  readonly refundsCents: number;
  readonly feeCollectedCents?: number;
  readonly feeRefundsCents?: number;
  readonly unresolvedCount?: number;
};

// Constraint: rows must cover every cent; fees are never taxed (0446); money returned in full keeps none.
export function recordedVisitTax(e: VisitTaxEvidence | undefined, visit: VisitMoney): number | null {
  const fees = visit.feeCollectedCents ?? 0;
  const collected = visit.grossCollectedCents - fees;
  const refunded = visit.refundsCents - (visit.feeRefundsCents ?? 0);
  if (collected === 0 && refunded === 0) return 0;
  if (collected === refunded && (visit.unresolvedCount ?? 0) === 0) return 0;
  if (!e || e.untaxedRows > 0 || e.untaxedCardCents !== fees || e.taxedAmountCents !== collected) return null;
  if (refunded > 0 && (e.refundsWithoutReversal > 0 || e.refundedCents !== refunded)) return null;
  if (e.reversedTaxCents > e.taxCents) return null;
  return e.taxCents - e.reversedTaxCents;
}

export type TaxSourceRows = {
  readonly charges: ReadonlyArray<{ appointmentId: string; status: string | null; livemode: boolean | null; amountCents: number | null; taxSettingsId: string | null; taxCents: number | null }>;
  readonly settlements: ReadonlyArray<{ appointmentId: string; method: string; amountCents: number | null; taxSettingsId: string | null; taxCents: number | null }>;
  readonly externalPayments: ReadonlyArray<{ appointmentId: string; state: string; amountCents: number | null }>;
  readonly refunds: ReadonlyArray<{ appointmentId: string | null; status: string; legacy: boolean; amountCents: number | null; reversedTaxCents: number | null; ofFee?: boolean }>;
};

const PAID = new Set(["paid_cash", "paid_e_transfer", "paid_other_external"]);

export function taxEvidenceByVisit(rows: TaxSourceRows): Map<string, VisitTaxEvidence> {
  const out = new Map<string, { taxedAmountCents: number; taxCents: number; untaxedRows: number; untaxedCardCents: number; refundedCents: number; reversedTaxCents: number; refundsWithoutReversal: number }>();
  const at = (id: string) => {
    let v = out.get(id);
    if (!v) out.set(id, (v = { ...NO_TAX_EVIDENCE }));
    return v;
  };
  const taxed = (id: string, amount: number | null, settings: string | null, tax: number | null, card: boolean) => {
    const v = at(id);
    if (settings && typeof amount === "number" && typeof tax === "number") { v.taxedAmountCents += amount; v.taxCents += tax; }
    else if (card && typeof amount === "number") v.untaxedCardCents += amount;
    else v.untaxedRows += 1;
  };
  for (const c of rows.charges) if (c.status === "succeeded" && c.livemode === true) taxed(c.appointmentId, c.amountCents, c.taxSettingsId, c.taxCents, true);
  for (const s of rows.settlements) if (PAID.has(s.method)) taxed(s.appointmentId, s.amountCents, s.taxSettingsId, s.taxCents, false);
  for (const x of rows.externalPayments) if (x.state === "confirmed") at(x.appointmentId).untaxedRows += 1;
  for (const r of rows.refunds) {
    if (!r.appointmentId || r.legacy || r.ofFee || r.status !== "succeeded") continue;
    const v = at(r.appointmentId);
    v.refundedCents += r.amountCents ?? 0;
    if (typeof r.reversedTaxCents === "number") v.reversedTaxCents += r.reversedTaxCents;
    else v.refundsWithoutReversal += 1;
  }
  return out;
}

export function taxBeforeRefunds(e: VisitTaxEvidence | undefined, visit: VisitMoney): number | null {
  const fees = visit.feeCollectedCents ?? 0;
  return e && e.untaxedRows === 0 && e.untaxedCardCents === fees && e.taxedAmountCents === visit.grossCollectedCents - fees ? e.taxCents : null;
}
