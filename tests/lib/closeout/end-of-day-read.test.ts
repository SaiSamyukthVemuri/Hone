import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
type Rec = { table: string; columns: string; filters: string[] };
const h = vi.hoisted(() => ({
  recs: [] as Rec[],
  data: {} as Record<string, unknown[]>,
  fail: new Set<string>(),
  rpc: { data: null as unknown, error: null as unknown },
  states: vi.fn(),
  billed: new Set<string>(),
  bills: vi.fn(),
  next: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string) => { h.recs.push({ table: `rpc:${name}`, columns: "", filters: [] }); return h.rpc; },
    from: (table: string) => {
      const rec: Rec = { table, columns: "", filters: [] };
      h.recs.push(rec);
      const q: Record<string, unknown> = {};
      q.select = (c: string) => { rec.columns = c; return q; };
      for (const m of ["eq", "neq", "in", "is", "gte", "lt", "order", "limit"]) {
        q[m] = (...args: unknown[]) => { rec.filters.push(`${m}:${args.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join("=")}`); return q; };
      }
      q.then = (resolve: (v: unknown) => unknown) => {
        const key = table === "sessions" && rec.filters.includes("is:appointment_id=null") ? "walkins" : table;
        return resolve(h.fail.has(key) ? { data: null, error: { code: "42501" } } : { data: h.data[key] ?? [], error: null });
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/billing/appointment-payment-state", () => ({ getAppointmentPaymentStates: h.states, isBilledVisit: (_: unknown, id: string) => h.billed.has(id) }));
vi.mock("@/lib/billing/billed-visits", () => ({ readBilledVisits: h.bills }));
vi.mock("@/lib/dashboard/next-visit-for-roster", () => ({ getNextVisitsForRoster: h.next }));
import { loadEndOfDay, type EndOfDayRequest } from "@/lib/closeout/end-of-day-read";

const client = (over = {}) => ({ id: "c1", name: "Ada Example", archived_at: null, date_of_birth: "1990-01-01", phone: "1", email: "a@example.test", address: "1 Road", ...over });
const appt = (over = {}) => ({
  id: "a1", starts_at: "2026-11-02T15:00:00Z", ends_at: "2026-11-02T15:45:00Z", status: "completed", client_id: "c1",
  postcare_email_sent_at: null, postcare_email_failed_at: null, postcare_email_claimed_at: null, postcare_email_send_attempts: 0,
  client: client(), service: { name: "Electrolysis", modality: "electrolysis" }, practitioner: { id: "p-me", display_name: "Robin Example" }, ...over,
});
const session = (over = {}) => ({
  id: "s1", appointment_id: "a1", client_id: "c1", practitioner_id: "p-me", started_at: "2026-11-02T15:00:00Z", modality: "electrolysis",
  aftercare_and_risks_explained_at: "2026-11-02T15:40:00Z", chart_completed_at: "2026-11-02T15:45:00Z", chart_completion_tracked: true, laser_entries: [], ...over,
});
const req = (over: Partial<EndOfDayRequest> = {}): EndOfDayRequest => ({
  studio: { id: "studio-1", timezone: "America/Toronto", postcare_aftercare_text: null },
  viewer: { practitionerId: "p-me", isOwner: true },
  practitionerFilter: null,
  day: "2026-11-02",
  todayLocal: "2026-11-02",
  nowIso: "2026-11-02T23:00:00Z",
  ...over,
});
const kinds = (v: Awaited<ReturnType<typeof loadEndOfDay>>) => [...v.open, ...v.waiting, ...v.finished].flatMap((x) => x.items.map((i) => i.kind));
const read = (table: string) => h.recs.filter((r) => r.table === table);

beforeEach(() => {
  h.recs.length = 0;
  h.fail.clear();
  h.billed.clear();
  h.data = { appointments: [appt()], sessions: [session()], session_blocks: [{ id: "b1", session_id: "s1", probe_lot_number: "L1", sort_order: 1 }] };
  h.rpc = { data: [{ account_status: "active" }], error: null };
  h.states.mockReset().mockResolvedValue(new Map([["a1", "paid"]]));
  h.bills.mockReset().mockResolvedValue({ ok: true, billed: new Map() });
  h.next.mockReset().mockResolvedValue(new Map([["a1", {}]]));
});

describe("what it reads", () => {
  it("scopes every table to the studio and the visits to the studio's own day", async () => {
    h.data.consent_form_templates = [{ id: "t1", title: "T", form_type: "treatment_consent", version: 1, is_live: true }];
    await loadEndOfDay(req());
    expect(h.recs.filter((r) => !r.table.startsWith("rpc:")).length).toBeGreaterThanOrEqual(6);
    for (const r of h.recs.filter((x) => !x.table.startsWith("rpc:"))) expect(r.filters, r.table).toContain("eq:studio_id=studio-1");
    expect(read("appointments")[0]!.filters).toEqual(expect.arrayContaining(["gte:starts_at=2026-11-02T05:00:00.000Z", "lt:starts_at=2026-11-03T05:00:00.000Z", "neq:status=cancelled"]));
  });
  it("Mine narrows both booked visits and charts with no booking to the viewer", async () => {
    await loadEndOfDay(req({ practitionerFilter: "p-me" }));
    expect(read("appointments")[0]!.filters).toContain("eq:practitioner_id=p-me");
    expect(read("sessions").find((r) => r.filters.includes("is:appointment_id=null"))!.filters).toContain("eq:practitioner_id=p-me");
  });
  it("reads no payment data at all for someone who is not the owner", async () => {
    h.states.mockResolvedValue(new Map([["a1", "chargeable"]]));
    const v = await loadEndOfDay(req({ viewer: { practitionerId: "p-me", isOwner: false } }));
    expect(h.states).not.toHaveBeenCalled();
    await loadEndOfDay(req());
    expect(h.states).toHaveBeenCalledExactlyOnceWith("studio-1", ["a1"], "America/Toronto", true);
    h.recs.length = 0;
    h.bills.mockClear();
    await loadEndOfDay(req({ viewer: { practitionerId: "p-me", isOwner: false } }));
    expect(h.bills).not.toHaveBeenCalled();
    expect(read("appointment_settlements")).toEqual([]);
    expect(h.recs.some((r) => r.table.startsWith("rpc:"))).toBe(false);
    expect(kinds(v)).toEqual([]);
    expect(v.unchecked).toEqual([]);
  });
  it("never asks for signature text, form text or a card authorization", async () => {
    h.data.consent_form_templates = [{ id: "t1", title: "T", form_type: "treatment_consent", version: 1, is_live: true }];
    await loadEndOfDay(req());
    expect(read("client_consent_signatures")[0]!.columns).not.toMatch(/signature_name|body|hash/);
    expect(read("consent_form_templates")[0]!.filters.join()).not.toMatch(/card_authorization|photo_consent/);
  });
});

describe("what it reports", () => {
  it("a finished visit has nothing left", async () => {
    const v = await loadEndOfDay(req());
    expect([v.todoCount, v.finished.length, v.unchecked]).toEqual([0, 1, []]);
  });
  it("finds a missing chart, a missing lot and a missing detail", async () => {
    h.data.sessions = [];
    expect(kinds(await loadEndOfDay(req()))).toEqual(["charting"]);
    h.data.sessions = [session()];
    h.data.session_blocks = [{ id: "b1", session_id: "s1", probe_lot_number: " ", sort_order: 1 }];
    h.data.appointments = [appt({ client: client({ address: null }) })];
    expect(kinds(await loadEndOfDay(req()))).toEqual(["probe_lot", "client_details"]);
  });
  it("a laser chart is judged on its laser entries, not on electrolysis areas", async () => {
    h.data.session_blocks = [];
    h.data.sessions = [session({ modality: "laser", laser_entries: [{ deleted_at: null }] })];
    expect(kinds(await loadEndOfDay(req()))).toEqual([]);
    h.data.sessions = [session({ modality: "laser", laser_entries: [{ deleted_at: "2026-11-02T16:00:00Z" }] })];
    expect(kinds(await loadEndOfDay(req()))).toEqual(["charting"]);
  });
  it("uses the newest intake and the newest signature per form", async () => {
    h.data.client_intake_forms = [
      { client_id: "c1", status: "reviewed", created_at: "2026-01-01T00:00:00Z" },
      { client_id: "c1", status: "submitted", created_at: "2026-10-01T00:00:00Z" },
    ];
    h.data.consent_form_templates = [{ id: "t1", title: "T", form_type: "treatment_consent", version: 2, is_live: true }];
    h.data.client_consent_signatures = [
      { client_id: "c1", template_id: "t1", template_version: 1, response: "accepted" },
      { client_id: "c1", template_id: "t1", template_version: 2, response: "accepted" },
    ];
    expect(kinds(await loadEndOfDay(req()))).toEqual(["intake_review", "consent"]);
  });
  it("a transfer still to confirm is named, from the bill", async () => {
    h.states.mockResolvedValue(new Map([["a1", "chargeable"]]));
    h.billed.add("a1");
    h.bills.mockResolvedValue({ ok: true, billed: new Map([["a1", { externals: [{ amountCents: 1, state: "pending_confirmation" }] }]]) });
    expect(kinds(await loadEndOfDay(req()))).toEqual(["payment_unconfirmed"]);
  });
  it("shows the name the client prefers, not the stored one", async () => {
    h.data.appointments = [appt({ client: client({ preferred_name: "Addie" }) })];
    h.data.sessions = [session(), session({ id: "s9", appointment_id: null, client: client({ id: "c2", name: "Bo Example", preferred_name: "Bee" }), client_id: "c2" })];
    const v = await loadEndOfDay(req());
    const names = [...v.open, ...v.waiting, ...v.finished].map((x) => x.visit.client.displayName);
    expect(names).toContain("Addie");
    expect(names).not.toContain("Ada Example");
    expect(read("appointments")[0]!.columns).toContain("preferred_name");
  });
  it("a visit still under way is counted, not judged", async () => {
    h.data.appointments = [appt({ status: "confirmed", ends_at: "2026-11-02T23:30:00Z" })];
    const v = await loadEndOfDay(req());
    expect([v.upcoming, kinds(v)]).toEqual([1, []]);
  });
});

describe("a studio that records no payments in Hone", () => {
  beforeEach(() => {
    h.states.mockResolvedValue(new Map([["a1", "chargeable"]]));
    h.rpc = { data: [], error: null };
  });
  it("is not told every visit is unpaid", async () => {
    const v = await loadEndOfDay(req());
    expect([kinds(v), v.paymentsUsed]).toEqual([[], false]);
  });
  it("is told once it has recorded one, or when that cannot be read", async () => {
    h.data.appointment_settlements = [{ id: "x" }];
    expect(kinds(await loadEndOfDay(req()))).toEqual(["payment_due"]);
    h.data.appointment_settlements = [];
    h.fail.add("appointment_settlements");
    expect(kinds(await loadEndOfDay(req()))).toEqual(["payment_due"]);
  });
});

describe("a read that fails is never shown as nothing left", () => {
  it.each(["appointments", "walkins", "sessions", "session_blocks"])("%s: the whole day fails", async (table) => {
    h.fail.add(table);
    await expect(loadEndOfDay(req())).rejects.toThrow("Failed to load the day");
  });
  it.each([["client_intake_forms", "intake"], ["consent_form_templates", "forms"]] as const)("%s: named as not checked", async (table, name) => {
    h.fail.add(table);
    expect((await loadEndOfDay(req())).unchecked).toEqual([name]);
  });
  it("next visits and payments are named, and no missing next visit is claimed", async () => {
    h.next.mockRejectedValue(new Error("x"));
    h.states.mockResolvedValue(new Map([["a1", "unavailable"]]));
    const v = await loadEndOfDay(req());
    expect([...v.unchecked].sort()).toEqual(["next_visit", "payments"]);
    expect(kinds(v)).toEqual([]);
  });
  it("a bill that cannot be read is named once", async () => {
    h.bills.mockResolvedValue({ ok: false });
    expect((await loadEndOfDay(req())).unchecked).toEqual(["payments"]);
  });
});
