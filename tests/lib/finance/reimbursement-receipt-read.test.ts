import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ jurisdiction: vi.fn(), createClient: vi.fn() }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: h.jurisdiction }));
vi.mock("@/lib/supabase/server", () => ({ createClient: h.createClient }));

import { loadReimbursementReceipt } from "@/lib/finance/reimbursement-receipt-read";

const CLIENT = "11111111-1111-4111-8111-111111111111";
const STUDIO = { id: "s1", name: "Studio One", timezone: "America/Toronto", legal_entity_name: "Studio One Inc.", address: "1 Example Street", owner_email: "owner@example.com", postcare_contact_email: null };
type Reply = { data: unknown; error: unknown };
const ok = (data: unknown): Reply => ({ data, error: null });
const failed: Reply = { data: null, error: { message: "boom" } };

const healthy = (): Record<string, Reply | Reply[]> => ({
  clients: [ok({ id: CLIENT, name: "Ada Record", preferred_name: "Ada" }), ok({ name: "Ada Record", date_of_birth: "1990-05-04" })],
  client_legal_identities: ok({ client_id: CLIENT, legal_given_name: "Adaline", legal_middle_name: null, legal_family_name: "Record" }),
  appointments: [
    ok([{ id: "a1", client_id: CLIENT, starts_at: "2026-03-10T15:00:00Z", status: "completed", practitioner_id: "p1", service_id: "v1", duration_minutes: 60 }]),
    ok([{ id: "a1", practitioner_id: "p1", service: { name: "Electrolysis" }, sessions: [] }]),
  ],
  sessions: ok([]), payment_charge_attempts: ok([]), manual_fee_charge_attempts: ok([]), visit_bills: ok([]), visit_external_payments: ok([]), payment_refunds: ok([]), payment_refund_reviews: ok([]),
  insurance_payments: ok([]),
  appointment_settlements: ok([{ id: "x1", appointment_id: "a1", method: "paid_cash", amount_cents: 11300, currency: "cad", quoted_amount_cents: 10000, tax_cents: 1300, tax_settings_id: "t1", receipt_settings: { id: "t1", studio_id: "s1", registration_number: "TX-871" } }]),
  sale_tax_lines: ok([{ sale_id: "x1", label: "HST", rate_milli_pct: 13000, tax_cents: 1300 }]),
  services: ok([{ id: "v1", name: "Electrolysis" }]),
  practitioners: ok([{ id: "p1", display_name: "Practitioner One" }, { id: "p2", display_name: " Practitioner Two " }, { id: "p3", display_name: null }]),
});
type Chart = { practitioner_id: string | null; performed_by_practitioner_id: string | null; deleted_at: string | null };
const charted = (...sessions: Chart[]) => ({ appointments: [(healthy().appointments as Reply[])[0], ok([{ id: "a1", practitioner_id: "p1", service: { name: "Electrolysis" }, sessions }])] });
const chart = (recordedBy: string | null, performedBy: string | null = null, deletedAt: string | null = null): Chart => ({ practitioner_id: recordedBy, performed_by_practitioner_id: performedBy, deleted_at: deletedAt });
function db(over: Record<string, Reply | Reply[]> = {}) {
  const replies = { ...healthy(), ...over };
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];
  const seen: Record<string, number> = {};
  const client = {
    from: (table: string) => {
      const reply = replies[table];
      const n = (seen[table] = (seen[table] ?? 0) + 1) - 1;
      const answer = Array.isArray(reply) ? reply[n] : reply;
      const chain: unknown = new Proxy({}, {
        get: (_t, prop: string) => prop === "then" ? (res: (v: unknown) => void) => res(answer) : (...args: unknown[]) => { calls.push({ table, method: prop, args }); return chain; },
      });
      return chain;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}
const load = (client: SupabaseClient, over: Partial<Parameters<typeof loadReimbursementReceipt>[0]> = {}) =>
  loadReimbursementReceipt({ practitioner: { role: "owner" }, studio: STUDIO, clientId: CLIENT, from: undefined, to: undefined, now: new Date("2026-12-22T15:00:00Z"), supabaseClient: client, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  h.jurisdiction.mockResolvedValue({ ok: true, jurisdiction: { country: "CA", currency: "cad" } });
});

describe("loading an insurer receipt", () => {
  it("uses the client's legal name, the studio's details and the tax recorded with the visit", async () => {
    const r = await load(db().client);
    expect(r).toMatchObject({ ok: true, currency: "cad", receipt: {
      studio: { name: "Studio One", legalName: "Studio One Inc.", address: "1 Example Street", contactEmail: "owner@example.com" },
      client: { documentName: "Adaline Record", dateOfBirth: "1990-05-04" },
      range: { startLocal: "2026-01-01", endLocalInclusive: "2026-12-22" },
      visits: [{ appointmentId: "a1", localDate: "2026-03-10", serviceName: "Electrolysis", paidCents: 11300, taxCents: 1300 }],
    } });
  });
  it("uses the name on record when no legal name is saved", async () => {
    expect(await load(db({ client_legal_identities: ok(null) }).client)).toMatchObject({ ok: true, receipt: { client: { documentName: "Ada Record" } } });
  });
  it("names who the chart says performed the visit, not who it was booked with", async () => {
    const one = { id: "p1", name: "Practitioner One" };
    const two = { id: "p2", name: "Practitioner Two" };
    const cases: Array<[string, Chart[], unknown[]]> = [
      ["performer set on the chart", [chart("p1", "p2")], [two]],
      ["chart written by someone else, no performer set", [chart("p2")], [two]],
      ["no chart", [], [one]],
      ["only a deleted chart", [chart("p2", "p2", "2026-03-11T00:00:00Z")], [one]],
      ["two charts, one person", [chart("p1", "p2"), chart("p2")], [two]],
      ["two charts, two people", [chart("p2"), chart("p1")], [one, two]],
      ["a chart that names nobody", [chart(null)], []],
      ["a person with no saved name", [chart("p3")], [{ id: "p3", name: null }]],
    ];
    for (const [label, charts, practitioners] of cases) {
      const r = await load(db(charted(...charts)).client);
      expect(r.ok && r.receipt.visits.map((v) => v.practitioners), label).toEqual([practitioners]);
    }
  });
  it("gives the tax registration saved with the sale, and only this studio's", async () => {
    expect(await load(db().client)).toMatchObject({ ok: true, receipt: { visits: [{ taxCents: 1300, taxRegistration: "TX-871" }] } });
    const settled = (healthy().appointment_settlements as Reply).data as Array<Record<string, unknown>>;
    for (const receipt_settings of [null, { id: "t1", studio_id: "s2", registration_number: "TX-871" }, { id: "t2", studio_id: "s1", registration_number: "TX-871" }]) {
      expect(await load(db({ appointment_settlements: ok([{ ...settled[0], receipt_settings }]) }).client)).toMatchObject({ ok: true, receipt: { visits: [{ taxCents: 1300, taxRegistration: null }] } });
    }
  });
  it("leaves out a visit an insurer already paid part of, and says to use the superbill", async () => {
    expect(await load(db({ insurance_payments: ok([{ appointment_id: "a1", posted_minor: 5000 }]) }).client)).toMatchObject({ ok: true, receipt: { visits: [], leftOut: [{ appointmentId: "a1", why: "An insurer already paid part of this visit. Use the superbill" }] } });
  });
  it("lists a card payment's tax with its registration", async () => {
    const card = { id: "x2", charge_reason: "session_payment", status: "succeeded", amount_cents: 11300, currency: "cad", refund_status: null, refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null, stripe_livemode: true, appointment_id: "a1", session_id: null, visit_bill_id: null, stripe_payment_intent_id: "pi_1", tax_cents: 1300, tax_settings_id: "t1", receipt_settings: { id: "t1", studio_id: "s1", registration_number: "TX-871" } };
    const r = await load(db({ appointment_settlements: ok([]), payment_charge_attempts: [ok([]), ok([card]), ok([card])] }).client);
    expect(r).toMatchObject({ ok: true, receipt: { visits: [{ payments: [{ label: "Card", cents: 11300 }], taxCents: 1300, taxRegistration: "TX-871" }] } });
  });
  it("refuses anyone who is not the owner before any read", async () => {
    for (const role of ["practitioner", "receptionist", "", "OWNER"]) {
      const { client, calls } = db();
      expect(await load(client, { practitioner: { role } })).toEqual({ ok: false, refusal: "not_owner" });
      expect(calls).toEqual([]);
    }
    expect(h.jurisdiction).not.toHaveBeenCalled();
    expect(h.createClient).not.toHaveBeenCalled();
  });
  it("leaves tax unknown when two payments could own it, or none recorded it", async () => {
    const settled = (healthy().appointment_settlements as Reply).data as Array<Record<string, unknown>>;
    for (const rows of [[...settled, ...settled], [{ ...settled[0], tax_cents: null }]]) {
      expect(await load(db({ appointment_settlements: [healthy().appointment_settlements as Reply, ok(rows)] }).client)).toMatchObject({ ok: true, receipt: { visits: [{ taxCents: null }] } });
    }
  });
  it("limits every table it reads to the signed-in studio or to this client", async () => {
    const { client, calls } = db();
    await load(client);
    const reads = calls.filter((c) => c.method === "select").length;
    const scoped = calls.filter((c) => c.method === "eq" && ((c.args[0] === "studio_id" && c.args[1] === "s1") || (c.table === "client_legal_identities" && c.args[0] === "client_id" && c.args[1] === CLIENT))).length;
    expect(reads).toBeGreaterThan(10);
    expect(scoped).toBe(reads);
  });
  it("answers not found for a client of another studio, and reads no money", async () => {
    const { client, calls } = db({ clients: ok(null) });
    expect(await load(client)).toEqual({ ok: false, refusal: "not_found" });
    expect(calls.some((c) => c.table === "appointments" || c.table === "client_legal_identities")).toBe(false);
  });
  it("shows nothing when any record it depends on cannot be read", async () => {
    for (const table of ["appointments", "client_legal_identities", "appointment_settlements", "payment_charge_attempts", "visit_bills", "payment_refunds", "practitioners", "insurance_payments"]) {
      expect(await load(db({ [table]: failed }).client), table).toEqual({ ok: false, refusal: "unavailable" });
    }
    const first = healthy().appointment_settlements as Reply;
    expect(await load(db({ appointment_settlements: [first, failed] }).client), "tax read").toEqual({ ok: false, refusal: "unavailable" });
    const person = (healthy().clients as Reply[])[0];
    expect(await load(db({ clients: [person, failed] }).client), "name read").toEqual({ ok: false, refusal: "unavailable" });
    const visits = (healthy().appointments as Reply[])[0];
    expect(await load(db({ appointments: [visits, failed] }).client), "chart and service read").toEqual({ ok: false, refusal: "unavailable" });
    expect(await load(db({ appointments: [visits, ok([])] }).client), "a visit missing from the chart read").toEqual({ ok: false, refusal: "unavailable" });
  });
  it("never calls a paid visit's service missing because another read of the names failed", async () => {
    expect(await load(db({ services: failed }).client)).toMatchObject({ ok: true, receipt: { visits: [{ serviceName: "Electrolysis" }], leftOut: [] } });
  });
  it("refuses bad dates and an unknown currency without reading the client", async () => {
    const { client, calls } = db();
    expect(await load(client, { from: "2026-05-01", to: "2026-04-01" })).toEqual({ ok: false, refusal: "bad_range" });
    h.jurisdiction.mockResolvedValue({ ok: false, reason: "missing" });
    expect(await load(client)).toEqual({ ok: false, refusal: "currency_unknown" });
    expect(calls).toEqual([]);
  });
});
