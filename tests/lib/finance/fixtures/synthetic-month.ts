// One synthetic month (November 2026) of transactions. Every id and name is invented.
export type Row = Record<string, unknown>;
export type Rows = Record<string, Row[]>;

export const STUDIO = "10000000-0000-4000-8000-000000000001";
const TAX = "20000000-0000-4000-8000-000000000001";
export const NOW = new Date("2026-12-22T15:00:00Z");
// The same studio seen on Thursday 26 November, with visits still ahead of it. Only on request, so the month's pinned totals stay as they are.
export const BOOKINGS_NOW = new Date("2026-11-26T18:00:00Z");
export const BOOKINGS = ["todayDone", "todayLater", "pastOpen", "cancelledVisit", "nextWeek", "inJanuary", "inFebruary", "inMarch", "noPriceUnpaid", "noPriceCash", "noPriceCard", "noService", "openPaid", "settling", "refundedCash"] as const;
export const MONTH = ["dstCash", "exemptTransfer", "card", "split", "partPaid", "discount", "tip", "fullRefundSingleCard", "fullRefundSplitCard", "partRefundSplitCard", "voidThenTransfer", "noShowFee", "waived", "stillOwes", "disputed", "lateNight", "octoberLate"] as const;
export const WITH_BOOKINGS: readonly string[] = [...MONTH, ...BOOKINGS];
const PRAC = "p1";
const SECOND = "p2";
const LIST: Record<string, number | null> = { taxable: 10000, exempt: 8000, unpriced: null };

export type Region = { country: "CA" | "US"; currency: "cad" | "usd"; timezone: string; rate: number; late: string; octLate: string };
// late: 23:30 local on 30 Nov. octLate: 23:30 local on 31 Oct (daylight time, the clocks change on 1 Nov).
export const CA: Region = { country: "CA", currency: "cad", timezone: "America/Toronto", rate: 13000, late: "2026-12-01T04:30:00.000Z", octLate: "2026-11-01T03:30:00.000Z" };
export const US: Region = { country: "US", currency: "usd", timezone: "America/Los_Angeles", rate: 0, late: "2026-12-01T07:30:00.000Z", octLate: "2026-11-01T06:30:00.000Z" };

export function syntheticMonth(r: Region, only?: readonly string[]): Rows {
  const rows: Rows = { appointments: [], sessions: [], payment_charge_attempts: [], appointment_settlements: [], visit_bills: [], visit_external_payments: [], payment_refunds: [], payment_refund_reviews: [], manual_fee_charge_attempts: [], sale_tax_lines: [], client_pricing: [], clients: [], services: [], practitioners: [{ id: PRAC, studio_id: STUDIO, display_name: "Practitioner One", active: true }], stripe_disputes: [], payment_refund_failure_reviews: [] };
  rows.services.push({ id: "taxable", studio_id: STUDIO, name: "Electrolysis", price_cents: 10000 }, { id: "exempt", studio_id: STUDIO, name: "Exempt service", price_cents: 8000 }, { id: "unpriced", studio_id: STUDIO, name: "Consultation", price_cents: null });
  const base = { studio_id: STUDIO, currency: r.currency };
  const taxOf = (sub: number, svc: string) => (svc === "exempt" ? 0 : Math.round((sub * r.rate) / 100000));
  const taxCols = (sub: number, svc: string) => (r.rate === 0 ? { tax_settings_id: null, tax_date: null, subtotal_cents: null, tax_cents: null } : { tax_settings_id: TAX, tax_date: "2026-11-10", subtotal_cents: sub, tax_cents: taxOf(sub, svc) });
  const line = (kind: string, id: string, sub: number, svc: string) => { if (taxOf(sub, svc) > 0) rows.sale_tax_lines.push({ id: "tl-" + id, studio_id: STUDIO, sale_kind: kind, sale_id: id, label: "HST", rate_milli_pct: r.rate, tax_cents: taxOf(sub, svc) }); };
  const visit = (id: string, starts: string, svc = "taxable", status = "completed", prac = PRAC) => {
    const client = "30000000-0000-4000-8000-" + String(rows.clients.length + 1).padStart(12, "0");
    rows.clients.push({ id: client, studio_id: STUDIO, name: "Client " + id, preferred_name: null, archived_at: null });
    rows.appointments.push({ id, studio_id: STUDIO, client_id: client, status, starts_at: starts, ends_at: new Date(Date.parse(starts) + 3600000).toISOString(), created_at: "2026-10-20T12:00:00.000Z", cancelled_at: null, cancellation_reason: null, practitioner_id: prac, service_id: svc === "none" ? null : svc, duration_minutes: 60, referral_source: null, clients: { name: "Client " + id, preferred_name: null }, service: svc === "none" ? null : { name: rows.services.find((s) => s.id === svc)!.name, price_cents: LIST[svc] } });
  };
  const settle = (id: string, method: string, sub: number, o: { quote?: number; svc?: string } = {}) => {
    const svc = o.svc ?? "taxable";
    const waived = method === "waived";
    rows.appointment_settlements.push({ ...base, id: "s-" + id, appointment_id: id, method, amount_cents: waived ? sub : sub + taxOf(sub, svc), quoted_amount_cents: o.quote ?? sub, superseded_at: null, recorded_at: "2026-11-10T12:00:00.000Z", ...(waived ? { tax_settings_id: null, tax_date: null, subtotal_cents: null, tax_cents: null } : taxCols(sub, svc)) });
    if (!waived) line("settlement", "s-" + id, sub, svc);
  };
  const card = (id: string, amount: number, o: Row = {}) => {
    rows.payment_charge_attempts.push({ ...base, id: "k-" + id, charge_reason: "session_payment", status: "succeeded", amount_cents: amount, refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null, stripe_livemode: true, appointment_id: id, session_id: null, visit_bill_id: null, stripe_payment_intent_id: "pi-" + id, created_at: "2026-11-10T12:00:00.000Z", charged_at: "2026-11-10T12:00:00.000Z", tax_settings_id: null, tax_cents: null, ...o });
  };
  const session = (id: string) => rows.sessions.push({ id: "z-" + id, studio_id: STUDIO, appointment_id: id, deleted_at: null, price_paid_cents: null });
  const bill = (id: string, sub: number, o: Row = {}) => { rows.visit_bills.push({ ...base, id: "b-" + id, appointment_id: id, total_cents: sub + taxOf(sub, "taxable"), superseded_at: null, supersedes_id: null, ...taxCols(sub, "taxable"), ...o }); line("visit_bill", "b-" + id, sub, "taxable"); };
  const ext = (id: string, n: number, method: string, cents: number, state = "confirmed") => rows.visit_external_payments.push({ ...base, id: "x-" + id + "-" + n, appointment_id: id, method, amount_cents: cents, state, recorded_at: "2026-11-10T12:00:00.000Z" });
  const refund = (id: string, cents: number, o: Row) => rows.payment_refunds.push({ ...base, id: "r-" + id, appointment_id: id, attempt_id: null, external_payment_id: null, stripe_refund_id: "re-" + id, amount_cents: cents, status: "succeeded", legacy: false, kind: "payment_reversal", reversed_tax_cents: null, requested_at: "2026-12-03T12:00:00.000Z", ...o });
  const gross = (sub: number) => sub + taxOf(sub, "taxable");
  const add: Record<string, () => void> = {
    dstCash: () => { visit("dstCash", "2026-11-01T09:30:00.000Z"); settle("dstCash", "paid_cash", 10000); },
    exemptTransfer: () => { visit("exemptTransfer", "2026-11-02T15:00:00.000Z", "exempt"); settle("exemptTransfer", "paid_e_transfer", 8000, { svc: "exempt" }); },
    card: () => { visit("card", "2026-11-03T15:00:00.000Z"); session("card"); card("card", gross(10000), { session_id: "z-card", ...taxCols(10000, "taxable") }); },
    split: () => { visit("split", "2026-11-05T15:00:00.000Z"); bill("split", 20000); card("split", 10000, { visit_bill_id: "b-split" }); ext("split", 1, "paid_cash", gross(20000) - 10000); },
    partPaid: () => { visit("partPaid", "2026-11-07T15:00:00.000Z"); settle("partPaid", "paid_cash", 5000, { quote: 10000 }); },
    discount: () => { visit("discount", "2026-11-09T15:00:00.000Z"); bill("discount", 9000); ext("discount", 1, "paid_cash", gross(9000)); },
    tip: () => { visit("tip", "2026-11-10T15:00:00.000Z", "exempt"); settle("tip", "paid_cash", 9000, { quote: 8000, svc: "exempt" }); },
    fullRefundSingleCard: () => { const id = "fullRefundSingleCard"; visit(id, "2026-11-12T15:00:00.000Z"); session(id); card(id, gross(10000), { session_id: "z-" + id, ...taxCols(10000, "taxable"), refund_status: "succeeded", refund_amount_cents: gross(10000), stripe_refund_status: "succeeded", stripe_refund_id: "re-" + id }); refund(id, gross(10000), { attempt_id: "k-" + id, legacy: true, kind: "payment_reversal" }); },
    fullRefundSplitCard: () => { const id = "fullRefundSplitCard"; visit(id, "2026-11-13T15:00:00.000Z"); bill(id, 10000); card(id, gross(10000), { visit_bill_id: "b-" + id }); refund(id, gross(10000), { attempt_id: "k-" + id }); },
    partRefundSplitCard: () => { const id = "partRefundSplitCard"; visit(id, "2026-11-14T15:00:00.000Z"); bill(id, 10000, { superseded_at: "2026-11-20T12:00:00.000Z" }); bill(id, 6000, { id: "b2-" + id, supersedes_id: "b-" + id }); card(id, gross(10000), { visit_bill_id: "b-" + id }); refund(id, gross(4000), { attempt_id: "k-" + id, kind: "price_reduction", reversed_tax_cents: taxOf(4000, "taxable"), requested_at: "2026-11-20T12:00:00.000Z" }); },
    voidThenTransfer: () => { const id = "voidThenTransfer"; visit(id, "2026-11-16T15:00:00.000Z"); bill(id, 8000); ext(id, 1, "paid_cash", gross(8000), "voided"); ext(id, 2, "paid_e_transfer", gross(8000)); },
    noShowFee: () => { visit("noShowFee", "2026-11-18T15:00:00.000Z", "taxable", "no_show"); card("noShowFee", 5000, { charge_reason: "no_show_fee" }); },
    waived: () => { visit("waived", "2026-11-20T15:00:00.000Z"); settle("waived", "waived", 10000); },
    stillOwes: () => { visit("stillOwes", "2026-11-24T15:00:00.000Z"); settle("stillOwes", "still_owes", 10000); },
    disputed: () => { visit("disputed", "2026-11-25T15:00:00.000Z"); session("disputed"); card("disputed", gross(10000), { session_id: "z-disputed", ...taxCols(10000, "taxable") }); rows.stripe_disputes.push({ studio_id: STUDIO, charge: "disputed", amount_cents: gross(10000), status: "lost" }); },
    lateNight: () => { visit("lateNight", r.late); settle("lateNight", "paid_cash", 10000); },
    octoberLate: () => { visit("octoberLate", r.octLate); settle("octoberLate", "paid_cash", 10000); },
    todayDone: () => { visit("todayDone", "2026-11-26T15:00:00.000Z", "taxable", "completed", SECOND); settle("todayDone", "paid_cash", 10000); },
    todayLater: () => visit("todayLater", "2026-11-26T21:00:00.000Z", "taxable", "confirmed"),
    pastOpen: () => visit("pastOpen", "2026-11-25T17:00:00.000Z", "exempt", "confirmed"),
    cancelledVisit: () => visit("cancelledVisit", "2026-11-27T15:00:00.000Z", "taxable", "cancelled"),
    nextWeek: () => visit("nextWeek", "2026-12-03T15:00:00.000Z", "taxable", "confirmed", SECOND),
    inJanuary: () => visit("inJanuary", "2027-01-12T15:00:00.000Z", "exempt", "confirmed"),
    inFebruary: () => visit("inFebruary", "2027-02-15T15:00:00.000Z", "taxable", "confirmed"),
    inMarch: () => visit("inMarch", "2027-03-05T15:00:00.000Z", "taxable", "confirmed"),
    noPriceUnpaid: () => visit("noPriceUnpaid", "2026-11-23T15:00:00.000Z", "unpriced"),
    noPriceCash: () => { visit("noPriceCash", "2026-11-23T17:00:00.000Z", "unpriced"); settle("noPriceCash", "paid_cash", 4000); },
    noPriceCard: () => { visit("noPriceCard", "2026-11-23T19:00:00.000Z", "unpriced"); session("noPriceCard"); card("noPriceCard", gross(4500), { session_id: "z-noPriceCard", ...taxCols(4500, "taxable") }); },
    noService: () => visit("noService", "2026-11-28T15:00:00.000Z", "none", "confirmed"),
    openPaid: () => { visit("openPaid", "2026-11-24T17:00:00.000Z", "taxable", "confirmed"); settle("openPaid", "paid_cash", 10000); },
    settling: () => { visit("settling", "2026-11-24T19:00:00.000Z"); session("settling"); card("settling", gross(10000), { status: "pending_stripe", session_id: "z-settling", charged_at: null, ...taxCols(10000, "taxable") }); },
    refundedCash: () => { visit("refundedCash", "2026-11-26T16:00:00.000Z"); bill("refundedCash", 9000); ext("refundedCash", 1, "paid_cash", gross(9000)); refund("refundedCash", gross(9000), { external_payment_id: "x-refundedCash-1", requested_at: "2027-01-05T12:00:00.000Z" }); },
  };
  if (only?.some((k) => (BOOKINGS as readonly string[]).includes(k))) rows.practitioners.push({ id: SECOND, studio_id: STUDIO, display_name: "Practitioner Two", active: true });
  for (const [k, f] of Object.entries(add)) if (only ? only.includes(k) : (MONTH as readonly string[]).includes(k)) f();
  return rows;
}

type Op = [string, string, unknown];
export function fakeSupabase(rows: () => Rows): unknown {
  return {
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "no such function" } }),
    from: (table: string) => {
      const ops: Op[] = [];
      const order: string[] = [];
      let limit = 1000, from = 0, single = false, or = false;
      const cmp = (a: unknown, b: unknown) => (/^\d{4}-\d\d-\d\dT/.test(String(a)) ? Date.parse(String(a)) - Date.parse(String(b)) : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
      const run = () => {
        if (or) throw new Error("fake: paging is not supported");
        let out = (rows()[table] ?? []).filter((r) => ops.every(([op, c, v]) => {
          const x = r[c] ?? null;
          if (op === "eq") return x === v; if (op === "in") return (v as unknown[]).includes(x); if (op === "is") return x === v; if (op === "not") return x !== v;
          if (x === null) return false;
          const d = cmp(x, v); return op === "gte" ? d >= 0 : op === "gt" ? d > 0 : op === "lte" ? d <= 0 : d < 0;
        }));
        out = [...out].sort((a, b) => { for (const k of order) { const d = cmp(a[k], b[k]); if (d) return d; } return 0; });
        const count = out.length;
        out = out.slice(from, from + limit);
        return { data: single ? out[0] ?? null : out, error: null, count };
      };
      const q: Record<string, unknown> = {
        select: () => q, eq: (c: string, v: unknown) => (ops.push(["eq", c, v]), q), in: (c: string, v: unknown) => (ops.push(["in", c, v]), q), is: (c: string, v: unknown) => (ops.push(["is", c, v]), q),
        not: (c: string, _o: string, v: unknown) => (ops.push(["not", c, v]), q), gte: (c: string, v: unknown) => (ops.push(["gte", c, v]), q), gt: (c: string, v: unknown) => (ops.push(["gt", c, v]), q), lte: (c: string, v: unknown) => (ops.push(["lte", c, v]), q), lt: (c: string, v: unknown) => (ops.push(["lt", c, v]), q),
        or: () => ((or = true), q), order: (c: string) => (order.push(c), q), limit: (n: number) => ((limit = n), q), range: (a: number, b: number) => ((from = a), (limit = b - a + 1), q),
        maybeSingle: () => ((single = true), q), single: () => ((single = true), q), returns: () => q, then: (res: (v: unknown) => void, rej: (e: unknown) => void) => { try { res(run()); } catch (e) { rej(e); } },
      };
      return q;
    },
  };
}
