type Row = Record<string, unknown>;
export type Rows = Record<string, Row[]>;

export const SCENARIO_NOW = new Date("2026-11-04T12:00:00Z");
export const STUDIO = { id: "s1", timezone: "America/Toronto" };
export const CLIENT_ID = "11111111-1111-4111-8111-111111111111";
const APPT = "a1";

const HST = { studio_id: "s1", label: "hst", rate_milli_pct: 13000 };
const settled = (method: string, amount: number, over: Row = {}): Row => ({
  id: "st1", studio_id: "s1", appointment_id: APPT, method, amount_cents: amount, quoted_amount_cents: 10000, currency: "cad",
  tax_settings_id: null, subtotal_cents: null, tax_cents: null, superseded_at: null, recorded_at: "2026-10-01T16:00:00Z", supersedes_id: null, ...over,
});
const taxed = (method: string, subtotal: number, tax: number, over: Row = {}) =>
  settled(method, subtotal + tax, { tax_settings_id: "ts1", subtotal_cents: subtotal, tax_cents: tax, ...over });
const line = (taxCents: number, over: Row = {}): Row => ({ id: "l1", ...HST, sale_kind: "settlement", sale_id: "st1", tax_cents: taxCents, ...over });
const bill = (over: Row = {}): Row => ({
  id: "b1", studio_id: "s1", appointment_id: APPT, total_cents: 11300, currency: "cad", superseded_at: null, supersedes_id: null,
  tax_settings_id: "ts1", subtotal_cents: 10000, tax_cents: 1300, ...over,
});
const billLine = line(1300, { sale_kind: "visit_bill", sale_id: "b1" });
const cash = (amount: number, over: Row = {}): Row => ({ id: "x1", studio_id: "s1", appointment_id: APPT, method: "paid_cash", amount_cents: amount, currency: "cad", state: "confirmed", ...over });
const pendingTransfer = (amount: number) => cash(amount, { id: "x2", method: "paid_e_transfer", state: "pending_confirmation" });
const returned = (amount: number): Row => ({ id: "r1", studio_id: "s1", appointment_id: APPT, attempt_id: null, external_payment_id: "x1", amount_cents: amount, currency: "cad", status: "succeeded", kind: "payment_reversal", legacy: false, stripe_refund_id: null });
const onBill = (over: Row): Row => card({ visit_bill_id: "b1", ...over });
const billedVisit: Rows = { visit_bills: [bill()], sale_tax_lines: [billLine] };
const card = (over: Row): Row => ({
  id: "p1", created_at: "2026-10-01T16:00:00Z", studio_id: "s1", charge_reason: "session_payment", session_id: "ss1", appointment_id: APPT, visit_bill_id: null,
  status: "succeeded", amount_cents: 11300, currency: "cad", refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null,
  stripe_charge_refund_event_id: null, stripe_livemode: true, stripe_payment_intent_id: "pi_1", ...over,
});

export type Scenario = {
  name: string;
  rows: Rows;
  owed: number | "not_established";
  tax: string | null;
  collected: number;
  part?: { total: number; paid: number; owed: number; text: string };
};

export const SCENARIOS: Scenario[] = [
  { name: "a taxed visit marked still owing: $100 + $13", owed: 11300, collected: 0, tax: "Service $100.00 + HST $13.00",
    rows: { appointment_settlements: [taxed("still_owes", 10000, 1300)], sale_tax_lines: [line(1300)] } },
  { name: "two named taxes", owed: 11498, collected: 0, tax: "Service $100.00 + GST $5.00 + QST $9.98",
    rows: { appointment_settlements: [taxed("still_owes", 10000, 1498)], sale_tax_lines: [line(500, { label: "GST", rate_milli_pct: 5000 }), line(998, { id: "l2", label: "QST", rate_milli_pct: 9975 })] } },
  { name: "part paid in cash, tax included", owed: 6300, collected: 5000, part: { total: 11300, paid: 5000, owed: 6300, text: "Total $113.00 · Paid $50.00 · Remaining balance $63.00" }, tax: "Service $100.00 + HST $13.00, less $50.00 already settled",
    rows: { appointment_settlements: [taxed("paid_cash", 4425, 575)], sale_tax_lines: [line(575)] } },
  { name: "paid the pre-tax price but not all of the tax", owed: 800, collected: 10500, part: { total: 11300, paid: 10500, owed: 800, text: "Total $113.00 · Paid $105.00 · Remaining balance $8.00" }, tax: "Service $100.00 + HST $13.00, less $105.00 already settled",
    rows: { appointment_settlements: [taxed("paid_cash", 9292, 1208)], sale_tax_lines: [line(1208)] } },
  { name: "part paid against a taxed bill", owed: 7300, collected: 4000, part: { total: 11300, paid: 4000, owed: 7300, text: "Total $113.00 · Paid $40.00 · Remaining balance $73.00" }, tax: "Service $100.00 + HST $13.00, less $40.00 already settled",
    rows: { visit_bills: [bill()], sale_tax_lines: [billLine], visit_external_payments: [cash(4000)] } },
  { name: "a taxed bill part paid, then its price reduced with $22.60 returned", owed: 5650, collected: 5650, part: { total: 9040, paid: 3390, owed: 5650, text: "Total $90.40 · Paid $33.90 · Remaining balance $56.50" }, tax: "Service $80.00 + HST $10.40, less $33.90 already settled",
    rows: {
      visit_bills: [bill({ superseded_at: "2026-10-02T00:00:00Z" }), bill({ id: "b2", supersedes_id: "b1", total_cents: 9040, subtotal_cents: 8000, tax_cents: 1040 })],
      sale_tax_lines: [billLine], visit_external_payments: [cash(5650)],
      payment_refunds: [{ id: "r1", studio_id: "s1", appointment_id: APPT, attempt_id: null, external_payment_id: "x1", amount_cents: 2260, currency: "cad", status: "succeeded", kind: "price_reduction", legacy: false, stripe_refund_id: null }],
    } },
  { name: "a card payment fully refunded, then marked still owing", owed: 11300, collected: 0, tax: "Service $100.00 + HST $13.00",
    rows: { payment_charge_attempts: [card({ refund_status: "succeeded", refund_amount_cents: 11300, stripe_refund_status: "succeeded", stripe_refund_id: "re_1", stripe_charge_refund_event_id: "evt_1" })],
      appointment_settlements: [taxed("still_owes", 10000, 1300)], sale_tax_lines: [line(1300)] } },
  { name: "a waived fee", owed: 0, collected: 0, tax: null,
    rows: { appointment_settlements: [settled("waived", 10000)] } },
  { name: "paid in full with tax", owed: 0, collected: 11300, tax: null,
    rows: { appointment_settlements: [taxed("paid_cash", 10000, 1300)], sale_tax_lines: [line(1300)] } },
  { name: "a card charge still pending beside a still-owes record", owed: "not_established", collected: 0, tax: null,
    rows: { payment_charge_attempts: [card({ status: "pending_stripe" })], appointment_settlements: [taxed("still_owes", 10000, 1300)], sale_tax_lines: [line(1300)] } },
  { name: "a historical visit with no tax recorded, in a studio that charges tax now", owed: 10000, collected: 0, tax: null,
    rows: { appointment_settlements: [settled("still_owes", 10000)], studio_taxes: [{ id: "t1", studio_id: "s1", rate_milli_pct: 13000, effective_to: null }] } },
  { name: "a visit taxed at 13% before the studio moved to 15% and raised its price", owed: 11300, collected: 0, tax: "Service $100.00 + HST $13.00",
    rows: { appointment_settlements: [taxed("still_owes", 10000, 1300)], sale_tax_lines: [line(1300)], studio_taxes: [{ id: "t1", studio_id: "s1", rate_milli_pct: 15000, effective_to: null }],
      services: [{ id: "svc", studio_id: "s1", name: "Facial", price_cents: 12000 }] } },
  { name: "a zero-price visit", owed: 0, collected: 0, tax: null,
    rows: { appointment_settlements: [taxed("still_owes", 0, 0, { quoted_amount_cents: 0 })], services: [{ id: "svc", studio_id: "s1", name: "Facial", price_cents: 0 }] } },
  { name: "tax recorded with no readable tax line", owed: "not_established", collected: 0, tax: null,
    rows: { appointment_settlements: [taxed("still_owes", 10000, 1300)] } },
];

// 0622: $50 of a $113 fee was recorded first, and the $63 left has its own bill naming that record.
const balanceBill = (over: Row = {}): Row => bill({ total_cents: 6300, subtotal_cents: 5575, tax_cents: 725, opening_settlement_id: "st1", ...over });
const afterPartPayment: Rows = {
  appointment_settlements: [taxed("paid_cash", 4425, 575)], visit_bills: [balanceBill()],
  sale_tax_lines: [line(575), line(725, { id: "l2", sale_kind: "visit_bill", sale_id: "b1" })],
};
const EXAMPLE = { total: 11300, paid: 5000, owed: 6300, text: "Total $113.00 · Paid $50.00 · Remaining balance $63.00" };

export const PART_PAID_SCENARIOS: Scenario[] = [
  { name: "$50 cash against a $113 bill", owed: 6300, collected: 5000, tax: "Service $100.00 + HST $13.00, less $50.00 already settled", part: EXAMPLE,
    rows: { ...billedVisit, visit_external_payments: [cash(5000)] } },
  { name: "$50 by card against a $113 bill", owed: 6300, collected: 5000, tax: "Service $100.00 + HST $13.00, less $50.00 already settled", part: EXAMPLE,
    rows: { ...billedVisit, payment_charge_attempts: [onBill({ amount_cents: 5000 })] } },
  { name: "$50 cash against an untaxed $113 fee", owed: 6300, collected: 5000, tax: null, part: EXAMPLE,
    rows: { appointment_settlements: [settled("paid_cash", 5000, { quoted_amount_cents: 11300 })] } },
  { name: "$50 against a historical $100 fee with no tax recorded, in a studio that charges tax now", owed: 5000, collected: 5000, tax: null, part: { total: 10000, paid: 5000, owed: 5000, text: "Total $100.00 · Paid $50.00 · Remaining balance $50.00" },
    rows: { appointment_settlements: [settled("paid_e_transfer", 5000)], studio_taxes: [{ id: "t1", studio_id: "s1", rate_milli_pct: 13000, effective_to: null }] } },
  { name: "$50 cash received and a $63 transfer nobody has confirmed", owed: 6300, collected: 5000, tax: "Service $100.00 + HST $13.00, less $50.00 already settled", part: { ...EXAMPLE, text: `${EXAMPLE.text} · Payment not confirmed $63.00` },
    rows: { ...billedVisit, visit_external_payments: [cash(5000), pendingTransfer(6300)] } },
  { name: "only an unconfirmed $113 transfer: nothing counts as paid", owed: 11300, collected: 0, tax: "Service $100.00 + HST $13.00",
    rows: { ...billedVisit, visit_external_payments: [pendingTransfer(11300)] } },
  { name: "$50 cash with $20 of it handed back, which does not reopen the balance", owed: 6300, collected: 5000, tax: "Service $100.00 + HST $13.00, less $50.00 already settled", part: { ...EXAMPLE, text: "Total $113.00 · Paid $50.00 · Refunded $20.00 · Remaining balance $63.00" },
    rows: { ...billedVisit, visit_external_payments: [cash(5000)], payment_refunds: [returned(2000)] } },
  { name: "$50 cash all handed back is not a part payment", owed: 6300, collected: 5000, tax: "Service $100.00 + HST $13.00, less $50.00 already settled",
    rows: { ...billedVisit, visit_external_payments: [cash(5000)], payment_refunds: [returned(5000)] } },
  { name: "a card payment refunded in full, then $50 cash against the same fee", owed: 6300, collected: 5000, tax: "Service $100.00 + HST $13.00, less $50.00 already settled", part: EXAMPLE,
    rows: { payment_charge_attempts: [card({ refund_status: "succeeded", refund_amount_cents: 11300, stripe_refund_status: "succeeded", stripe_refund_id: "re_1", stripe_charge_refund_event_id: "evt_1" })],
      appointment_settlements: [taxed("paid_cash", 4425, 575)], sale_tax_lines: [line(575)] } },
  { name: "$50 cash beside a card charge still pending", owed: "not_established", collected: 5000, tax: null,
    rows: { ...billedVisit, visit_external_payments: [cash(5000)], payment_charge_attempts: [onBill({ amount_cents: 6300, status: "pending_stripe" })] } },
  { name: "a balance bill with nothing on it yet", owed: 6300, collected: 5000, tax: "Service $100.00 + HST $13.00, less $50.00 already settled", part: EXAMPLE,
    rows: afterPartPayment },
  { name: "$50 recorded first, then $20 cash on the balance", owed: 4300, collected: 7000, tax: "Service $100.00 + HST $13.00, less $70.00 already settled", part: { total: 11300, paid: 7000, owed: 4300, text: "Total $113.00 · Paid $70.00 · Remaining balance $43.00" },
    rows: { ...afterPartPayment, visit_external_payments: [cash(2000)] } },
  { name: "$50 recorded first, then a $63 transfer nobody has confirmed", owed: 6300, collected: 5000, tax: "Service $100.00 + HST $13.00, less $50.00 already settled", part: { ...EXAMPLE, text: `${EXAMPLE.text} · Payment not confirmed $63.00` },
    rows: { ...afterPartPayment, visit_external_payments: [pendingTransfer(6300)] } },
  { name: "$50 recorded first, then the $63 balance by card", owed: 0, collected: 11300, tax: null,
    rows: { ...afterPartPayment, payment_charge_attempts: [onBill({ amount_cents: 6300 })] } },
  { name: "$50 recorded first, $40 more, then $10 of that handed back", owed: 2300, collected: 9000, tax: "Service $100.00 + HST $13.00, less $90.00 already settled", part: { total: 11300, paid: 9000, owed: 2300, text: "Total $113.00 · Paid $90.00 · Refunded $10.00 · Remaining balance $23.00" },
    rows: { ...afterPartPayment, visit_external_payments: [cash(4000)], payment_refunds: [returned(1000)] } },
  { name: "$50 recorded first, $40 more, then the price reduced by $11.30", owed: 2300, collected: 9000, tax: "Service $90.00 + HST $11.70, less $78.70 already settled", part: { total: 10170, paid: 7870, owed: 2300, text: "Total $101.70 · Paid $78.70 · Remaining balance $23.00" },
    rows: { ...afterPartPayment, visit_external_payments: [cash(4000)],
      visit_bills: [balanceBill({ superseded_at: "2026-10-02T00:00:00Z" }), balanceBill({ id: "b2", supersedes_id: "b1", total_cents: 5170, subtotal_cents: 4575, tax_cents: 595 })],
      payment_refunds: [{ ...returned(1130), kind: "price_reduction" }] } },
  { name: "$50 recorded first and corrected to $40, with $20 more that was entered twice", owed: 5300, collected: 6000, tax: "Service $100.00 + HST $13.00, less $60.00 already settled", part: { total: 11300, paid: 6000, owed: 5300, text: "Total $113.00 · Paid $60.00 · Remaining balance $53.00" },
    rows: {
      appointment_settlements: [taxed("paid_cash", 4425, 575, { superseded_at: "2026-10-09T00:00:00Z", superseded_by_settlement_id: "st2" }), taxed("paid_cash", 3540, 460, { id: "st2", supersedes_id: "st1", supersede_reason: "It was $40" })],
      visit_bills: [balanceBill({ superseded_at: "2026-10-09T00:00:00Z" }), balanceBill({ id: "b2", supersedes_id: "b1", opening_settlement_id: "st2", total_cents: 7300, subtotal_cents: 6460, tax_cents: 840 })],
      sale_tax_lines: [line(575), line(460, { id: "l3", sale_id: "st2" }), line(725, { id: "l2", sale_kind: "visit_bill", sale_id: "b1" }), line(840, { id: "l4", sale_kind: "visit_bill", sale_id: "b2" })],
      visit_external_payments: [cash(2000), cash(2000, { id: "x3", state: "voided", confirmed_at: "2026-10-05T00:00:00Z", voided_at: "2026-10-09T00:00:00Z", void_reason: "Entered twice" })] } },
  { name: "$50 of an untaxed $113 fee recorded first, then $20 cash", owed: 4300, collected: 7000, tax: null, part: { total: 11300, paid: 7000, owed: 4300, text: "Total $113.00 · Paid $70.00 · Remaining balance $43.00" },
    rows: { appointment_settlements: [settled("paid_cash", 5000, { quoted_amount_cents: 11300 })], visit_external_payments: [cash(2000)],
      visit_bills: [balanceBill({ tax_settings_id: null, subtotal_cents: null, tax_cents: null })] } },
  { name: "$0 recorded first, then $20 cash", owed: 9300, collected: 2000, tax: null, part: { total: 11300, paid: 2000, owed: 9300, text: "Total $113.00 · Paid $20.00 · Remaining balance $93.00" },
    rows: { appointment_settlements: [settled("paid_cash", 0, { quoted_amount_cents: 11300 })], visit_external_payments: [cash(2000)],
      visit_bills: [balanceBill({ total_cents: 11300, tax_settings_id: null, subtotal_cents: null, tax_cents: null })] } },
  { name: "$50 recorded in another currency", owed: "not_established", collected: 0, tax: null,
    rows: { appointment_settlements: [settled("paid_cash", 5000, { currency: "usd" })] } },
  { name: "$50 of a taxed fee whose recorded tax cannot be read", owed: "not_established", collected: 5000, tax: null,
    rows: { appointment_settlements: [taxed("paid_cash", 4425, 575)] } },
];

export function scenarioRows(s: Scenario): Rows {
  return {
    appointments: [{ id: APPT, studio_id: "s1", client_id: CLIENT_ID, service_id: "svc", practitioner_id: null, duration_minutes: 60, starts_at: "2026-10-01T14:00:00Z", ends_at: "2026-10-01T15:00:00Z", status: "completed", clients: { name: "Synthetic Client", preferred_name: null } }],
    clients: [{ id: CLIENT_ID, studio_id: "s1", name: "Synthetic Client", preferred_name: null }],
    sessions: [{ id: "ss1", studio_id: "s1", appointment_id: APPT, deleted_at: null, price_paid_cents: null }],
    services: [{ id: "svc", studio_id: "s1", name: "Facial", price_cents: 10000 }],
    ...s.rows,
  };
}

export function fakeSupabase(db: { rows: Rows; queried: string[] }) {
  return {
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "no such function" } }),
    from(table: string) {
      db.queried.push(table);
      const filters: Array<(r: Row) => boolean> = [];
      let limit = Infinity;
      const b: Record<string, unknown> = {};
      const where = (f: (r: Row) => boolean) => (filters.push(f), b);
      b.select = () => b;
      b.order = () => b;
      b.or = () => b;
      b.limit = (n: number) => ((limit = n), b);
      b.eq = (c: string, v: unknown) => where((r) => r[c] === v);
      b.in = (c: string, vs: unknown[]) => where((r) => vs.includes(r[c]));
      b.is = (c: string, v: unknown) => where((r) => (r[c] ?? null) === v);
      b.not = (c: string, _op: string, v: unknown) => where((r) => (r[c] ?? null) !== v);
      b.gte = (c: string, v: string) => where((r) => String(r[c]) >= v);
      b.lte = (c: string, v: string) => where((r) => String(r[c]) <= v);
      b.lt = (c: string, v: string) => where((r) => String(r[c]) < v);
      const matched = () => (db.rows[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(0, limit);
      b.maybeSingle = async () => ({ data: matched()[0] ?? null, error: null });
      b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: matched(), error: null }).then(res);
      return b;
    },
  };
}
