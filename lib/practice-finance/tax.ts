export type VisitTaxEvidence = {
  readonly taxedAmountCents: number;
  readonly taxCents: number;
  readonly untaxedRows: number;
  readonly refundedCents: number;
  readonly reversedTaxCents: number;
  readonly refundsWithoutReversal: number;
};

export const NO_TAX_EVIDENCE: VisitTaxEvidence = { taxedAmountCents: 0, taxCents: 0, untaxedRows: 0, refundedCents: 0, reversedTaxCents: 0, refundsWithoutReversal: 0 };

// Constraint: tax is known only when recorded tax rows cover every collected and refunded cent of the visit.
export function recordedVisitTax(e: VisitTaxEvidence | undefined, visit: { grossCollectedCents: number; refundsCents: number }): number | null {
  if (visit.grossCollectedCents === 0 && visit.refundsCents === 0) return 0;
  if (!e || e.untaxedRows > 0 || e.taxedAmountCents !== visit.grossCollectedCents) return null;
  if (visit.refundsCents > 0 && (e.refundsWithoutReversal > 0 || e.refundedCents !== visit.refundsCents)) return null;
  if (e.reversedTaxCents > e.taxCents) return null;
  return e.taxCents - e.reversedTaxCents;
}

export type TaxSourceRows = {
  readonly charges: ReadonlyArray<{ appointmentId: string; status: string | null; livemode: boolean | null; amountCents: number | null; taxSettingsId: string | null; taxCents: number | null }>;
  readonly settlements: ReadonlyArray<{ appointmentId: string; method: string; amountCents: number | null; taxSettingsId: string | null; taxCents: number | null }>;
  readonly externalPayments: ReadonlyArray<{ appointmentId: string; state: string; amountCents: number | null }>;
  readonly refunds: ReadonlyArray<{ appointmentId: string | null; status: string; legacy: boolean; amountCents: number | null; reversedTaxCents: number | null }>;
};

const PAID = new Set(["paid_cash", "paid_e_transfer", "paid_other_external"]);

export function taxEvidenceByVisit(rows: TaxSourceRows): Map<string, VisitTaxEvidence> {
  const out = new Map<string, { taxedAmountCents: number; taxCents: number; untaxedRows: number; refundedCents: number; reversedTaxCents: number; refundsWithoutReversal: number }>();
  const at = (id: string) => {
    let v = out.get(id);
    if (!v) out.set(id, (v = { ...NO_TAX_EVIDENCE }));
    return v;
  };
  const taxed = (id: string, amount: number | null, settings: string | null, tax: number | null) => {
    const v = at(id);
    if (settings && typeof amount === "number" && typeof tax === "number") { v.taxedAmountCents += amount; v.taxCents += tax; }
    else v.untaxedRows += 1;
  };
  for (const c of rows.charges) if (c.status === "succeeded" && c.livemode === true) taxed(c.appointmentId, c.amountCents, c.taxSettingsId, c.taxCents);
  for (const s of rows.settlements) if (PAID.has(s.method)) taxed(s.appointmentId, s.amountCents, s.taxSettingsId, s.taxCents);
  for (const x of rows.externalPayments) if (x.state === "confirmed") at(x.appointmentId).untaxedRows += 1;
  for (const r of rows.refunds) {
    if (!r.appointmentId || r.legacy || r.status !== "succeeded") continue;
    const v = at(r.appointmentId);
    v.refundedCents += r.amountCents ?? 0;
    if (typeof r.reversedTaxCents === "number") v.reversedTaxCents += r.reversedTaxCents;
    else v.refundsWithoutReversal += 1;
  }
  return out;
}
