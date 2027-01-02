// One invented studio, built visit by visit the way Hone stores it. No real client, studio or payment.
import { utcInstantFromLocal } from "@/lib/booking/tz";

export type Row = Record<string, unknown>;
export type Rows = Record<string, Row[]>;
export type Region = { country: "CA" | "US"; currency: "cad" | "usd"; timezone: string; rate: number };

export const KIT_STUDIO = "aaaaaaaa-0000-4000-8000-00000000000a";
export const HALIFAX: Region = { country: "CA", currency: "cad", timezone: "America/Halifax", rate: 15000 };
export const CHICAGO: Region = { country: "US", currency: "usd", timezone: "America/Chicago", rate: 0 };

export const instant = (local: string, timezone: string) => utcInstantFromLocal(local.slice(0, 10), local.slice(11, 16), timezone);
export const dayBefore = (day: string, n: number) => new Date(Date.parse(day + "T12:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);

const SERVICES = { s60: { name: "Electrolysis 60", price_cents: 12000 }, s30: { name: "Electrolysis 30", price_cents: 6500 }, ex: { name: "Untaxed care", price_cents: 8000 }, consult: { name: "Consultation", price_cents: null } };
export type ServiceKey = keyof typeof SERVICES;
const EMPTY = ["appointments", "sessions", "payment_charge_attempts", "appointment_settlements", "visit_bills", "visit_external_payments", "payment_refunds", "payment_refund_reviews", "payment_refund_failure_reviews", "manual_fee_charge_attempts", "sale_tax_lines", "client_pricing", "clients", "practice_expenses", "studio_tax_settings"];

export type StudioKit = ReturnType<typeof studioKit>;
export function studioKit(region: Region) {
  const rows: Rows = Object.fromEntries(EMPTY.map((t) => [t, []]));
  rows.studios = [{ id: KIT_STUDIO, created_at: "2024-01-05T12:00:00Z" }];
  rows.practitioners = [["prac-a", "Mara"], ["prac-b", "Teo"]].map(([id, display_name]) => ({ id, studio_id: KIT_STUDIO, display_name, active: true }));
  rows.services = Object.entries(SERVICES).map(([id, s]) => ({ id, studio_id: KIT_STUDIO, ...s }));
  const own = { studio_id: KIT_STUDIO, currency: region.currency };
  const serviceOf = new Map<string, ServiceKey>();
  const taxOn = (cents: number, service: ServiceKey) => (service === "ex" || service === "consult" ? 0 : Math.round((cents * region.rate) / 100_000));
  const taxed = (cents: number, service: ServiceKey) => (region.rate > 0 ? { tax_settings_id: "tx", tax_date: "2026-12-01", subtotal_cents: cents, tax_cents: taxOn(cents, service) } : { tax_settings_id: null, tax_date: null, subtotal_cents: null, tax_cents: null });
  const taxLine = (sale_kind: string, sale_id: string, cents: number, service: ServiceKey) => { if (taxOn(cents, service) > 0) rows.sale_tax_lines!.push({ id: "tl-" + sale_id, studio_id: KIT_STUDIO, sale_kind, sale_id, label: "HST", rate_milli_pct: region.rate, tax_cents: taxOn(cents, service) }); };
  let clients = 0;
  return {
    rows,
    withTax: (cents: number, service: ServiceKey = "s60") => cents + taxOn(cents, service),
    cardTax: (cents: number, service: ServiceKey) => ({ tax_settings_id: taxed(cents, service).tax_settings_id, tax_cents: taxed(cents, service).tax_cents }),
    visit(id: string, local: string, service: ServiceKey = "s60", status = "completed") {
      clients += 1;
      const client_id = "cl-" + clients, start = instant(local, region.timezone), minutes = service === "s30" ? 30 : 60;
      serviceOf.set(id, service);
      rows.clients!.push({ id: client_id, studio_id: KIT_STUDIO, name: "Client " + id, preferred_name: null, archived_at: null });
      rows.appointments!.push({ id, studio_id: KIT_STUDIO, client_id, status, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + minutes * 60_000).toISOString(), created_at: "2026-10-01T12:00:00Z", cancelled_at: null, cancellation_reason: null, practitioner_id: clients % 2 ? "prac-a" : "prac-b", service_id: service, duration_minutes: minutes, referral_source: null });
      rows.sessions!.push({ id: "z-" + id, studio_id: KIT_STUDIO, appointment_id: id, deleted_at: null, price_paid_cents: null });
    },
    settle(id: string, method: string, cents: number, over: Row = {}) {
      const service = serviceOf.get(id)!, waived = method === "waived", received = method.startsWith("paid_");
      rows.appointment_settlements!.push({ ...own, id: "s-" + id, appointment_id: id, method, amount_cents: received ? cents + taxOn(cents, service) : cents, quoted_amount_cents: cents, superseded_at: null, recorded_at: "2026-12-10T12:00:00Z", ...(waived ? { tax_settings_id: null, tax_date: null, subtotal_cents: null, tax_cents: null } : taxed(cents, service)), ...over });
      if (!waived) taxLine("settlement", "s-" + id, cents, service);
    },
    bill(id: string, cents: number, over: Row = {}) {
      const service = serviceOf.get(id)!, billId = String(over.id ?? "b-" + id);
      rows.visit_bills!.push({ ...own, id: billId, appointment_id: id, total_cents: cents + taxOn(cents, service), superseded_at: null, supersedes_id: null, ...taxed(cents, service), ...over });
      taxLine("visit_bill", billId, cents, service);
    },
    card(id: string, cents: number, over: Row = {}) {
      const key = "k-" + id;
      rows.payment_charge_attempts!.push({ ...own, id: key, charge_reason: "session_payment", status: "succeeded", amount_cents: cents, refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null, stripe_livemode: true, appointment_id: id, session_id: "z-" + id, visit_bill_id: null, stripe_payment_intent_id: "pi-" + id, created_at: "2026-12-10T12:00:00Z", charged_at: "2026-12-10T12:00:00Z", tax_settings_id: null, tax_cents: null, ...over });
      return key;
    },
    outside(id: string, method: string, cents: number) {
      const key = "x-" + id + "-" + rows.visit_external_payments!.length;
      rows.visit_external_payments!.push({ ...own, id: key, appointment_id: id, method, amount_cents: cents, state: "confirmed", recorded_at: "2026-12-10T12:00:00Z" });
      return key;
    },
    refund(id: string, cents: number, over: Row) {
      const key = "r-" + id;
      rows.payment_refunds!.push({ ...own, id: key, appointment_id: id, attempt_id: null, external_payment_id: null, stripe_refund_id: "re-" + id, amount_cents: cents, status: "succeeded", legacy: false, kind: "payment_reversal", reversed_tax_cents: null, requested_at: "2027-01-04T12:00:00Z", ...over });
    },
    expense(incurred_on: string, category_key: string, total_cents: number) {
      rows.practice_expenses!.push({ id: "e-" + rows.practice_expenses!.length, studio_id: KIT_STUDIO, incurred_on, vendor: null, category_key, total_cents, tax_cents: 0, tax_recoverable: false, business_use_percent: 100, currency: region.currency.toUpperCase(), payment_method: "card", notes: null, description: null, lines: null, import_batch_id: null, receipt_reference: null, receipt_id: null, recurring_template_id: null, voided_at: null, created_at: "2026-12-01T00:00:00Z", practice_expense_receipts: null });
    },
  };
}

// December 2026 with every kind of refund: a lowered price, a goodwill part refund, a card payment refunded in full and cash refunded in full.
export function decemberWithRefunds(region: Region): StudioKit {
  const k = studioKit(region);
  const paid = (id: string, local: string, service: ServiceKey, method: string, cents: number, over: Row = {}) => { k.visit(id, local, service); k.settle(id, method, cents, over); };
  paid("oldPrice", "2026-12-03 10:00", "s60", "paid_cash", 11000);
  paid("newPrice", "2026-12-12 10:00", "s60", "paid_cash", 12000);
  k.visit("cardOne", "2026-12-05 10:00", "s30"); k.card("cardOne", k.withTax(6500, "s30"), k.cardTax(6500, "s30"));
  paid("exempt", "2026-12-04 10:00", "ex", "paid_e_transfer", 8000);
  paid("noPricePaid", "2026-12-07 10:00", "consult", "paid_cash", 3000, { quoted_amount_cents: null });
  paid("tip", "2026-12-08 10:00", "ex", "paid_cash", 10000, { quoted_amount_cents: 8000 });
  k.visit("discount", "2026-12-09 10:00"); k.bill("discount", 10000); k.outside("discount", "paid_e_transfer", k.withTax(10000));
  k.visit("split", "2026-12-10 10:00"); k.bill("split", 12000); k.card("split", 5000, { visit_bill_id: "b-split" }); k.outside("split", "paid_cash", k.withTax(12000) - 5000);
  k.visit("twoDays", "2026-12-11 10:00"); k.bill("twoDays", 12000); k.outside("twoDays", "paid_cash", 8000); k.outside("twoDays", "paid_cash", k.withTax(12000) - 8000);
  k.visit("lowered", "2026-12-14 10:00"); k.bill("lowered", 12000, { superseded_at: "2026-12-20T00:00:00Z" }); k.bill("lowered", 9000, { id: "b2-lowered", supersedes_id: "b-lowered" });
  k.refund("lowered", k.withTax(12000) - k.withTax(9000), { attempt_id: k.card("lowered", k.withTax(12000), { visit_bill_id: "b-lowered" }), kind: "price_reduction", reversed_tax_cents: k.withTax(12000) - k.withTax(9000) - 3000 });
  k.visit("goodwill", "2026-12-15 10:00"); k.bill("goodwill", 12000); k.refund("goodwill", 4000, { attempt_id: k.card("goodwill", k.withTax(12000), { visit_bill_id: "b-goodwill" }) });
  k.visit("cardBack", "2026-12-16 10:00", "s30");
  k.refund("cardBack", k.withTax(6500, "s30"), { attempt_id: k.card("cardBack", k.withTax(6500, "s30"), { ...k.cardTax(6500, "s30"), refund_status: "succeeded", refund_amount_cents: k.withTax(6500, "s30"), stripe_refund_status: "succeeded", stripe_refund_id: "re-cardBack" }), legacy: true });
  k.visit("cashBack", "2026-12-17 10:00", "s30"); k.bill("cashBack", 6500); k.refund("cashBack", k.withTax(6500, "s30"), { external_payment_id: k.outside("cashBack", "paid_cash", k.withTax(6500, "s30")) });
  k.visit("lateCancel", "2026-12-18 10:00", "s60", "cancelled"); k.card("lateCancel", 4000, { charge_reason: "late_cancellation_fee", session_id: null });
  k.visit("noShow", "2026-12-19 10:00", "s60", "no_show"); k.card("noShow", 5000, { charge_reason: "no_show_fee", session_id: null });
  paid("waived", "2026-12-20 10:00", "s60", "waived", 12000);
  paid("stillOwes", "2026-12-21 10:00", "s60", "still_owes", 12000);
  paid("partPaid", "2026-12-22 10:00", "s60", "paid_cash", 5000, { quoted_amount_cents: 12000 });
  paid("lateDecember", "2026-12-23 10:00", "s30", "paid_cash", 6500);
  paid("afterMidnight", "2026-12-01 00:10", "s60", "paid_cash", 12000);
  paid("saturday", "2026-12-26 23:30", "s30", "paid_cash", 6500);
  paid("sunday", "2026-12-27 00:15", "s30", "paid_e_transfer", 6500);
  paid("today", "2026-12-31 09:00", "s30", "paid_cash", 6500);
  return k;
}

const MAX_ROWS = 1000;
const isInstant = (v: unknown) => /^\d{4}-\d\d-\d\dT/.test(String(v));
const compare = (a: unknown, b: unknown) => (isInstant(a) && isInstant(b) ? Date.parse(String(a)) - Date.parse(String(b)) : a === b ? 0 : String(a) < String(b) ? -1 : 1);

export type Traffic = { queries: number; running: number; peak: number };
// Answers like PostgREST: joins what is asked for and never returns more than 1,000 rows.
export function kitDatabase(rows: () => Rows, traffic: Traffic = { queries: 0, running: 0, peak: 0 }, broken: (table: string, from: number) => boolean = () => false): unknown {
  const joined = (table: string, r: Row, columns: string): Row => {
    if (table !== "appointments") return r;
    const client = rows().clients!.find((c) => c.id === r.client_id), service = rows().services!.find((s) => s.id === r.service_id);
    return { ...r, ...(columns.includes("clients(") ? { clients: client ? { name: client.name, preferred_name: client.preferred_name } : null } : {}), ...(columns.includes("services(") ? { service: service ? { name: service.name, price_cents: service.price_cents } : null } : {}) };
  };
  return {
    rpc: async () => ({ data: null, error: { code: "PGRST202", message: "no such function" } }),
    from: (table: string) => {
      const keep: Array<(r: Row) => boolean> = [], order: Array<[string, number]> = [];
      let limit = MAX_ROWS, from = 0, single = false, head = false, columns = "";
      const where = (test: (r: Row) => boolean) => { keep.push(test); return q; };
      const answer = () => {
        if (broken(table, from)) return { data: null, error: { message: "down" }, count: null };
        let out = (rows()[table] ?? []).filter((r) => keep.every((test) => test(r)));
        if (order.length > 0) out = [...out].sort((a, b) => { for (const [c, way] of order) { const d = compare(a[c], b[c]); if (d !== 0) return d * way; } return 0; });
        const count = out.length;
        out = out.slice(from, from + Math.min(limit, MAX_ROWS)).map((r) => joined(table, r, columns));
        return { data: head ? null : single ? out[0] ?? null : out, error: null, count };
      };
      const after = (c: string, v: unknown, ok: (d: number) => boolean) => where((r) => r[c] != null && ok(compare(r[c], v)));
      const same = (c: string, v: unknown) => where((r) => (r[c] ?? null) === v);
      const q: Record<string, unknown> = {
        select: (c: string, o?: { head?: boolean }) => { columns = c; head = o?.head === true; return q; },
        eq: same, is: same,
        in: (c: string, v: unknown[]) => { const set = new Set(v); return where((r) => set.has(r[c] ?? null)); },
        not: (c: string, _op: string, v: unknown) => where((r) => (r[c] ?? null) !== v),
        neq: (c: string, v: unknown) => where((r) => (r[c] ?? null) !== v),
        gte: (c: string, v: unknown) => after(c, v, (d) => d >= 0), gt: (c: string, v: unknown) => after(c, v, (d) => d > 0),
        lte: (c: string, v: unknown) => after(c, v, (d) => d <= 0), lt: (c: string, v: unknown) => after(c, v, (d) => d < 0),
        or: (e: string) => {
          const m = /^starts_at\.gt\."([^"]+)",and\(starts_at\.eq\."([^"]+)",id\.gt\."([^"]+)"\)$/.exec(e);
          if (!m) throw new Error("kit: this filter is not supported: " + e);
          return where((r) => compare(r.starts_at, m[1]) > 0 || (compare(r.starts_at, m[2]) === 0 && String(r.id) > m[3]!));
        },
        order: (c: string, o?: { ascending?: boolean }) => { order.push([c, o?.ascending === false ? -1 : 1]); return q; },
        limit: (n: number) => { limit = n; return q; }, range: (a: number, b: number) => { from = a; limit = b - a + 1; return q; },
        maybeSingle: () => { single = true; return q; }, single: () => { single = true; return q; }, returns: () => q,
        then: (done: (v: unknown) => unknown, failed: (e: unknown) => unknown) => {
          traffic.queries += 1; traffic.running += 1; traffic.peak = Math.max(traffic.peak, traffic.running);
          return new Promise((go) => { setTimeout(go, 0); }).then(() => { traffic.running -= 1; return answer(); }).then(done, failed);
        },
      };
      return q;
    },
  };
}
