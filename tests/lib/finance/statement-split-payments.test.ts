import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { readMoneyForAppointments } from "@/lib/finance/statement-money-read";
import { buildStatement } from "@/lib/finance/statement";
import { assembleClientInputs } from "@/lib/finance/statement-document-assemble";
import { buildStatementDocument, classifyVisit, collectedFigures, COLLECTED_COLUMN_NOTE } from "@/lib/finance/statement-document";
import { studioVisitStatus } from "@/lib/finance/statement-methods";
const STUDIO = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const T = "2026-11-10T15:00:00.000Z";
type Tables = Partial<Record<string, unknown[]>>;
function fake(tables: Tables, failing?: string) {
  return {
    from(table: string) {
      const q: Record<string, unknown> = {};
      const reasons: { in?: string[]; eq?: string } = {};
      const chain = () => q;
      Object.assign(q, {
        select: chain,
        eq: (col: string, v: string) => { if (col === "charge_reason") reasons.eq = v; return q; },
        is: chain,
        in: (col: string, v: string[]) => { if (col === "charge_reason") reasons.in = v; return q; },
        then: (res: (v: unknown) => unknown) => {
          let rows = (tables[table] ?? []) as Array<{ charge_reason?: string }>;
          if (reasons.in) rows = rows.filter((r) => reasons.in!.includes(r.charge_reason ?? ""));
          if (reasons.eq) rows = rows.filter((r) => r.charge_reason === reasons.eq);
          return res({ data: failing === table ? null : rows, error: failing === table ? { message: "x" } : null });
        },
      });
      return q;
    },
  } as never;
}
const SESSIONS = [{ id: "s1", appointment_id: A }];
const card = (cents: number) => ({ session_id: "s1", appointment_id: A, charge_reason: "session_payment", status: "succeeded", amount_cents: cents, currency: "cad", stripe_livemode: true, refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null });
const LEDGER: Tables = {
  sessions: SESSIONS,
  payment_charge_attempts: [card(10000)],
  visit_bills: [{ appointment_id: A, total_cents: 22500, currency: "cad" }],
  visit_external_payments: [
    { appointment_id: A, method: "paid_cash", amount_cents: 5000, currency: "cad", state: "confirmed" },
    { appointment_id: A, method: "paid_other_external", amount_cents: 7500, currency: "cad", state: "pending_confirmation" },
    { appointment_id: A, method: "paid_cash", amount_cents: 900, currency: "cad", state: "voided" },
  ],
  payment_refunds: [
    { appointment_id: A, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false },
    { appointment_id: A, amount_cents: 1000, currency: "cad", status: "failed", legacy: false },
    { appointment_id: A, amount_cents: 2500, currency: "cad", status: "succeeded", legacy: true },
  ],
};
async function build(tables: Tables) {
  const money = await readMoneyForAppointments(fake(tables), STUDIO, [A]);
  if (!money.ok) throw new Error("read failed");
  return { money, st: buildStatement({ studioCurrency: "cad", appointments: [{ id: A, practitionerId: null, startsAt: T }], cardRows: money.cardRows, settlementRows: money.settlementRows, legacyFeeRows: money.legacyFeeRows }) };
}
describe("the statement itemises a visit paid in parts", () => {
  it("uses the first matching external method even if voided, and keeps missing references distinct", async () => {
    const payment = { id: "shared", appointment_id: A, amount_cents: 5000, currency: "cad" };
    const refund = { appointment_id: A, amount_cents: 100, currency: "cad", status: "succeeded", legacy: false, kind: "payment_reversal" };
    const tables = {
      visit_external_payments: [
        { ...payment, method: "paid_e_transfer", state: "voided" },
        { ...payment, method: "paid_cash", state: "confirmed" },
      ],
      payment_refunds: [
        { ...refund, id: "one", external_payment_id: "shared" },
        { ...refund, id: "two", external_payment_id: "missing" },
        { ...refund, id: "three", external_payment_id: null },
      ],
    };
    const result = await readMoneyForAppointments(fake(tables), STUDIO, [A], { references: true });
    expect(result.ok && result.settlementRows).toMatchObject([
      { method: "paid_cash", via: "cash", reference: "shared" },
      { method: "partial_refund", via: "e_transfer", refundOf: "treatment", reference: "one" },
      { method: "partial_refund", via: "other", refundOf: "treatment", reference: "two" },
      { method: "partial_refund", via: "other", reference: "three" },
    ]);
    expect(result.ok && result.settlementRows[3]).not.toHaveProperty("refundOf");
    const plain = await readMoneyForAppointments(fake(tables), STUDIO, [A]);
    expect(plain.ok && plain.settlementRows).toHaveLength(4);
    if (plain.ok) for (const row of plain.settlementRows) {
      expect(row).not.toHaveProperty("reference");
      expect(row).not.toHaveProperty("via");
    }
  });
  it("totals reductions per bill and gaps per card without reordering interleaved refunds", async () => {
    const bill = { appointment_id: A, total_cents: 10000, currency: "cad" };
    const attempt = { ...card(5000), refund_status: "succeeded", refund_amount_cents: 1000 };
    const refund = { appointment_id: A, attempt_id: "first", currency: "cad", status: "succeeded", legacy: false, kind: "price_reduction" };
    const result = await readMoneyForAppointments(fake({
      visit_bills: [bill, { ...bill, appointment_id: "other" }],
      payment_charge_attempts: [{ ...attempt, id: "first" }, { ...attempt, id: "second" }],
      payment_refunds: [
        { ...refund, amount_cents: 200 },
        { ...refund, appointment_id: "other", attempt_id: null, amount_cents: 350 },
        { ...refund, attempt_id: "second", amount_cents: 400 },
        { ...refund, amount_cents: 100 },
        { ...refund, amount_cents: 800, legacy: true },
        { ...refund, amount_cents: 500, status: "failed" },
      ],
    }), STUDIO, [A, "other"]);
    expect(result.ok && result.settlementRows).toMatchObject([
      { method: "bill_total", appointmentId: A, reducedCents: 700 },
      { method: "bill_total", appointmentId: "other", reducedCents: 350 },
      { method: "partial_refund", appointmentId: A, amountCents: 200 },
      { method: "partial_refund", appointmentId: "other", amountCents: 350 },
      { method: "partial_refund", appointmentId: A, amountCents: 400 },
      { method: "partial_refund", appointmentId: A, amountCents: 100 },
      { method: "partial_refund", appointmentId: A, amountCents: 700 },
      { method: "partial_refund", appointmentId: A, amountCents: 600 },
    ]);
  });
  it("lists each payment at its full amount, the refund as its own line, and the unconfirmed transfer as owed, never as money", async () => {
    const { st } = await build(LEDGER);
    const k = st.all.kinds;
    expect(k.collected_card_session.cents).toBe(10000);
    expect(k.collected_cash).toEqual({ count: 1, cents: 5000 });
    expect(k.collected_other_external.count).toBe(0);
    expect(k.still_owes_note.count).toBe(1);
    expect(k.refunded_partial).toEqual({ count: 1, cents: 4000 });
    expect(k.bill_note.count).toBe(1);
    expect(st.all.collectedCents).toBe(15000);
    expect(st.reconciliation.rowsIn).toBe(st.reconciliation.rowsClassified);
  });
  it("a voided cash entry never appears", async () => {
    const { st } = await build(LEDGER);
    expect(st.all.kinds.collected_cash.count).toBe(1);
  });
  it("a refund still with Stripe is unresolved, so the visit cannot read as settled", async () => {
    const { st } = await build({ ...LEDGER, payment_refunds: [{ appointment_id: A, amount_cents: 4000, currency: "cad", status: "pending_stripe", legacy: false }] });
    expect(st.all.kinds.unresolved.count).toBe(1);
    expect(studioVisitStatus(st.visits[0].lines, 22500).label).toBe("Unresolved");
  });
  it("the pending amount reaches the visit's line (for 'Refund pending $X'), and a confirmed refund carries none", async () => {
    const pending = await build({ ...LEDGER, payment_refunds: [{ appointment_id: A, amount_cents: 4000, currency: "cad", status: "pending_stripe", legacy: false, kind: "payment_reversal" }] });
    const line = pending.st.visits[0].lines.find((l) => l.kind === "unresolved");
    expect(line?.pendingCents).toBe(4000);
    const confirmed = await build(LEDGER);
    expect(confirmed.st.visits[0].lines.some((l) => l.pendingCents !== undefined)).toBe(false);
  });
  it("only a succeeded price reduction is carried on the bill line; a reversal never is", async () => {
    const rev = await build({ ...LEDGER, payment_refunds: [{ appointment_id: A, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false, kind: "payment_reversal" }] });
    expect(rev.st.visits[0].lines.find((l) => l.kind === "bill_note")?.reducedCents).toBeUndefined();
    const red = await build({ ...LEDGER, payment_refunds: [{ appointment_id: A, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false, kind: "price_reduction" }] });
    expect(red.st.visits[0].lines.find((l) => l.kind === "bill_note")?.reducedCents).toBe(4000);
  });
  it("the visit pill says Partially refunded once part of the money has come back", async () => {
    const { st } = await build(LEDGER);
    expect(studioVisitStatus(st.visits[0].lines, 22500).label).toBe("Partially refunded");
  });
  it("a refund of a cash payment is itemised the same way", async () => {
    const { st } = await build({ ...LEDGER, payment_charge_attempts: [], payment_refunds: [{ appointment_id: A, amount_cents: 2000, currency: "cad", status: "succeeded", legacy: false }] });
    expect(st.all.kinds.refunded_partial.cents).toBe(2000);
    expect(st.all.kinds.collected_cash.cents).toBe(5000);
  });
});
describe("the client document judges a visit against its bill", () => {
  async function doc(tables: Tables) {
    const { money } = await build(tables);
    const out = assembleClientInputs({
      studioCurrency: "cad", timezone: "America/Toronto", nowIso: "2026-11-20T00:00:00.000Z",
      appointments: [{ id: A, clientId: "c1", startsAt: T, status: "completed", practitionerId: null, serviceId: null, durationMinutes: 60 }],
      cardRows: money.cardRows, settlementRows: money.settlementRows, legacyFeeRows: money.legacyFeeRows, serviceNames: new Map(), practitionerNames: new Map(),
    });
    return classifyVisit(out.visits[0]);
  }
  it("a lone $100 card part of a $225 bill is NOT read as the whole fee", async () => {
    const v = await doc({ payment_charge_attempts: [card(10000)], visit_bills: LEDGER.visit_bills, sessions: SESSIONS });
    expect(v.fee).toMatchObject({ state: "recorded", cents: 22500 });
    expect(v.state).not.toBe("paid");
    expect(v.paidCents).toBe(10000);
  });
  it("fully paid in parts, then $40 returned: the refund is shown and nothing is due again (Sam, 27 Nov 2026), as the checkout balance counts it", async () => {
    const v = await doc({
      payment_charge_attempts: [card(10000)], visit_bills: LEDGER.visit_bills, sessions: SESSIONS,
      visit_external_payments: [{ appointment_id: A, method: "paid_cash", amount_cents: 12500, currency: "cad", state: "confirmed" }],
      payment_refunds: [{ appointment_id: A, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false }],
    });
    expect(v.state).toBe("paid");
    expect(v.owedCents).toBeNull();
    expect(v.paidCents).toBe(22500);
    expect(v.refundedCents).toBe(4000);
  });
  it("a $0 bill with nothing received is no charge, not unpaid", async () => {
    const v = await doc({ visit_bills: [{ appointment_id: A, total_cents: 0, currency: "cad" }], sessions: SESSIONS });
    expect(v.state).toBe("no_charge");
    expect(v.owedCents).toBeNull();
  });
  it("a $100 bill with NOTHING received shows $100 due, not 'no payment record'", async () => {
    const v = await doc({ visit_bills: [{ appointment_id: A, total_cents: 10000, currency: "cad" }], sessions: SESSIONS });
    expect(v.state).toBe("confirmed_unpaid");
    expect(v.owedCents).toBe(10000);
    expect(v.reasons).toEqual([]);
  });
  it("a $100 bill whose only card attempts failed or were cancelled shows $100 due", async () => {
    const v = await doc({
      visit_bills: [{ appointment_id: A, total_cents: 10000, currency: "cad" }], sessions: SESSIONS,
      payment_charge_attempts: [{ ...card(10000), status: "failed" }, { ...card(10000), status: "canceled" }],
    });
    expect(v.state).toBe("confirmed_unpaid");
    expect(v.owedCents).toBe(10000);
    expect(v.paidCents).toBe(0);
  });
  it("the unconfirmed transfer leaves its amount owed against the bill", async () => {
    const v = await doc(LEDGER);
    expect(v.state).toBe("confirmed_unpaid");
    expect(v.owedCents).toBe(7500);
  });
  it("a payment reversal does NOT reopen a balance: $100 cash with $40 reversed on a $100 bill is paid (Sam, 27 Nov 2026)", async () => {
    const v = await doc({
      visit_bills: [{ appointment_id: A, total_cents: 10000, currency: "cad" }], sessions: SESSIONS,
      visit_external_payments: [{ appointment_id: A, method: "paid_cash", amount_cents: 10000, currency: "cad", state: "confirmed" }],
      payment_refunds: [{ appointment_id: A, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false, kind: "payment_reversal" }],
    });
    expect(v.state).toBe("paid");
    expect(v.owedCents).toBeNull();
    expect(v.refundedCents).toBe(4000);
  });
  it("a genuinely unpaid bill still shows what is owed: $225 bill with $185 received is $40 due, with or without a reversal on top", async () => {
    const base = { visit_bills: [{ appointment_id: A, total_cents: 22500, currency: "cad" }], sessions: SESSIONS,
      visit_external_payments: [{ appointment_id: A, method: "paid_cash", amount_cents: 18500, currency: "cad", state: "confirmed" }] };
    const plain = await doc(base);
    expect([plain.state, plain.owedCents]).toEqual(["confirmed_unpaid", 4000]);
    const withReversal = await doc({ ...base, payment_refunds: [{ appointment_id: A, amount_cents: 2000, currency: "cad", status: "succeeded", legacy: false, kind: "payment_reversal" }] });
    expect([withReversal.state, withReversal.owedCents]).toEqual(["confirmed_unpaid", 4000]);
  });
  it("a price reduction with money returned counts the same way: $60 cash on a bill reduced from $100 to $60, then $40 returned, leaves $20 retained and $40 due (Codex P1)", async () => {
    const v = await doc({
      visit_bills: [{ appointment_id: A, total_cents: 6000, currency: "cad" }], sessions: SESSIONS,
      visit_external_payments: [{ appointment_id: A, method: "paid_cash", amount_cents: 6000, currency: "cad", state: "confirmed" }],
      payment_refunds: [{ appointment_id: A, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false, kind: "price_reduction" }],
    });
    expect(v.state).toBe("confirmed_unpaid");
    expect(v.owedCents).toBe(4000);
  });
  it("a bill paid in full at $100 then reduced to $60 with $40 returned is paid: $60 retained against $60", async () => {
    const v = await doc({
      visit_bills: [{ appointment_id: A, total_cents: 6000, currency: "cad" }], sessions: SESSIONS,
      visit_external_payments: [{ appointment_id: A, method: "paid_cash", amount_cents: 10000, currency: "cad", state: "confirmed" }],
      payment_refunds: [{ appointment_id: A, amount_cents: 4000, currency: "cad", status: "succeeded", legacy: false, kind: "price_reduction" }],
    });
    expect(v.state).toBe("paid");
  });
  it("split refunds that total the whole charge are not counted twice beside the attempt's own full-refund mirror", async () => {
    const full = { ...card(10000), id: "att-1", refund_status: "refunded", refund_amount_cents: 10000 };
    const { st, money } = await build({
      payment_charge_attempts: [full], sessions: SESSIONS,
      payment_refunds: [
        { appointment_id: A, attempt_id: "att-1", amount_cents: 5000, currency: "cad", status: "succeeded", legacy: false, kind: "payment_reversal" },
        { appointment_id: A, attempt_id: "att-1", amount_cents: 5000, currency: "cad", status: "succeeded", legacy: false, kind: "payment_reversal" },
      ],
    });
    const refunded = st.all.kinds.refunded_partial.cents + st.all.kinds.refunded_card_session.cents;
    expect(refunded).toBe(10000);
    const inputs = assembleClientInputs({
      studioCurrency: "cad", timezone: "America/Toronto", nowIso: "2026-11-20T00:00:00.000Z",
      appointments: [{ id: A, clientId: "c1", startsAt: T, status: "completed", practitionerId: null, serviceId: null, durationMinutes: 60 }],
      cardRows: money.cardRows, settlementRows: money.settlementRows, legacyFeeRows: money.legacyFeeRows,
      serviceNames: new Map(), practitionerNames: new Map(),
    });
    const result = buildStatementDocument({
      studioId: "studio-1",
      identity: { studioName: "Studio One", legalEntityName: null, address: null, contactEmail: null },
      client: { id: "c1", name: "Synthetic client" },
      scope: { kind: "full_history" },
      currency: "cad",
      preparedOn: "2026-11-30",
      visits: inputs.visits,
      feeItems: inputs.feeItems,
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.document.visits).toHaveLength(1);
    expect(result.document.visits[0]).toMatchObject({ paidCents: 10000, refundedCents: 10000 });
    expect(collectedFigures(result.document)).toEqual({ grossCents: 10000, refundedCents: 10000, netCents: 0 });
    expect(studioVisitStatus(st.visits[0].lines, 10000).label).toBe("Fully refunded");
    expect(COLLECTED_COLUMN_NOTE).toContain("original payment when refunds appear on separate lines");
  });
});
