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
const cash = (amount: number): Row => ({ id: "x1", studio_id: "s1", appointment_id: APPT, method: "paid_cash", amount_cents: amount, currency: "cad", state: "confirmed" });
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
};

export const SCENARIOS: Scenario[] = [
  { name: "a taxed visit marked still owing: $100 + $13", owed: 11300, tax: "Service $100.00 + HST $13.00",
    rows: { appointment_settlements: [taxed("still_owes", 10000, 1300)], sale_tax_lines: [line(1300)] } },
  { name: "two named taxes", owed: 11498, tax: "Service $100.00 + GST $5.00 + QST $9.98",
    rows: { appointment_settlements: [taxed("still_owes", 10000, 1498)], sale_tax_lines: [line(500, { label: "GST", rate_milli_pct: 5000 }), line(998, { id: "l2", label: "QST", rate_milli_pct: 9975 })] } },
  { name: "part paid in cash, tax included", owed: 6300, tax: "Service $100.00 + HST $13.00, less $50.00 already settled",
    rows: { appointment_settlements: [taxed("paid_cash", 4425, 575)], sale_tax_lines: [line(575)] } },
  { name: "paid the pre-tax price but not all of the tax", owed: 800, tax: "Service $100.00 + HST $13.00, less $105.00 already settled",
    rows: { appointment_settlements: [taxed("paid_cash", 9292, 1208)], sale_tax_lines: [line(1208)] } },
  { name: "part paid against a taxed bill", owed: 7300, tax: "Service $100.00 + HST $13.00, less $40.00 already settled",
    rows: { visit_bills: [bill()], sale_tax_lines: [billLine], visit_external_payments: [cash(4000)] } },
  { name: "a taxed bill part paid, then its price reduced with $22.60 returned", owed: 5650, tax: "Service $80.00 + HST $10.40, less $33.90 already settled",
    rows: {
      visit_bills: [bill({ superseded_at: "2026-10-02T00:00:00Z" }), bill({ id: "b2", supersedes_id: "b1", total_cents: 9040, subtotal_cents: 8000, tax_cents: 1040 })],
      sale_tax_lines: [billLine], visit_external_payments: [cash(5650)],
      payment_refunds: [{ id: "r1", studio_id: "s1", appointment_id: APPT, attempt_id: null, external_payment_id: "x1", amount_cents: 2260, currency: "cad", status: "succeeded", kind: "price_reduction", legacy: false, stripe_refund_id: null }],
    } },
  { name: "a card payment fully refunded, then marked still owing", owed: 11300, tax: "Service $100.00 + HST $13.00",
    rows: { payment_charge_attempts: [card({ refund_status: "succeeded", refund_amount_cents: 11300, stripe_refund_status: "succeeded", stripe_refund_id: "re_1", stripe_charge_refund_event_id: "evt_1" })],
      appointment_settlements: [taxed("still_owes", 10000, 1300)], sale_tax_lines: [line(1300)] } },
  { name: "a waived fee", owed: 0, tax: null,
    rows: { appointment_settlements: [settled("waived", 10000)] } },
  { name: "paid in full with tax", owed: 0, tax: null,
    rows: { appointment_settlements: [taxed("paid_cash", 10000, 1300)], sale_tax_lines: [line(1300)] } },
  { name: "a card charge still pending beside a still-owes record", owed: "not_established", tax: null,
    rows: { payment_charge_attempts: [card({ status: "pending_stripe" })], appointment_settlements: [taxed("still_owes", 10000, 1300)], sale_tax_lines: [line(1300)] } },
  { name: "a historical visit with no tax recorded, in a studio that charges tax now", owed: 10000, tax: null,
    rows: { appointment_settlements: [settled("still_owes", 10000)], studio_taxes: [{ id: "t1", studio_id: "s1", rate_milli_pct: 13000, effective_to: null }] } },
  { name: "a visit taxed at 13% before the studio moved to 15% and raised its price", owed: 11300, tax: "Service $100.00 + HST $13.00",
    rows: { appointment_settlements: [taxed("still_owes", 10000, 1300)], sale_tax_lines: [line(1300)], studio_taxes: [{ id: "t1", studio_id: "s1", rate_milli_pct: 15000, effective_to: null }],
      services: [{ id: "svc", studio_id: "s1", name: "Facial", price_cents: 12000 }] } },
  { name: "a zero-price visit", owed: 0, tax: null,
    rows: { appointment_settlements: [taxed("still_owes", 0, 0, { quoted_amount_cents: 0 })], services: [{ id: "svc", studio_id: "s1", name: "Facial", price_cents: 0 }] } },
  { name: "tax recorded with no readable tax line", owed: "not_established", tax: null,
    rows: { appointment_settlements: [taxed("still_owes", 10000, 1300)] } },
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
