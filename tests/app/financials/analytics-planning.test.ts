import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PlanningPanel } from "@/app/(app)/financials/analytics/planning-panel";
import { scoreForecasts } from "@/lib/business-analytics/review/forecast";
import { loadPlanning } from "@/lib/business-analytics/server/planning-read";

const mocks = vi.hoisted(() => ({ appointments: vi.fn(), currency: vi.fn() }));
vi.mock("@/lib/finance/statement-money-read", () => ({ readAppointmentsKeyset: mocks.appointments }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: mocks.currency }));
const studio = { id: "studio", timezone: "America/Toronto" };
const owner = { studio_id: studio.id, role: "owner" };
const now = new Date("2026-03-08T06:00:00Z");
const appointment = { serviceId: "t", clientId: "private-identifier", durationMinutes: 60, status: "confirmed", startsAt: "2026-03-09T04:00:00Z" };
const service = { id: "t", studio_id: studio.id, price_cents: 10000, name: "private-service", modality: "laser" };
function database(count = 1, rows = [service]) {
  const from = vi.fn((table: string) => ({
    select() { return this; },
    eq(field: string, value: string) {
      if (field !== "studio_id" || value !== studio.id) throw Error("wrong tenant");
      return this;
    },
    gte() { return this; },
    lt() { return { count, error: null }; },
    limit() { return { data: rows, count: 1, error: null }; },
    table,
  }));
  return { from, rpc: vi.fn().mockResolvedValue({ data: null, error: null }) } as unknown as SupabaseClient;
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.currency.mockResolvedValue({ ok: true, jurisdiction: { currency: "cad" } });
  mocks.appointments.mockResolvedValue({ ok: true, rows: [appointment] });
});
describe("owner planning", () => {
  it.each([{ ...owner, role: "practitioner" }, { ...owner, role: "receptionist" }, { ...owner, studio_id: "other" }])("rejects unauthorized reads before data access", async user => {
    const db = database();
    expect(await loadPlanning(user, studio, null, now, db)).toEqual({ ok: false });
    expect(db.from).not.toHaveBeenCalled();
    expect(mocks.currency).not.toHaveBeenCalled();
    expect(mocks.appointments).not.toHaveBeenCalled();
  });
  it("scopes the history by studio-local day across DST and renders aggregated figures only", async () => {
    const db = database();
    const read = await loadPlanning(owner, studio, null, now, db);
    expect(mocks.appointments).toHaveBeenCalledWith(db, "studio", {
      startUtc: "2025-09-21T04:00:00.000Z", endUtc: "2026-06-07T04:00:00.000Z",
    });
    expect(mocks.currency).toHaveBeenCalledWith(studio.id);
    expect(JSON.stringify(read)).not.toContain("private-");
    const text = renderToStaticMarkup(createElement(PlanningPanel, { read, capacity: null, waiting: null }));
    expect(text).toContain("$100 CAD");
    expect(text).toContain("Needs 24 completed visits");
    expect(text).not.toContain("Treatment hours over 28 days");
  });
  it("suppresses incomplete, inconsistent and mixed studio inputs", async () => {
    for (const db of [database(2), database(1, []), database(1, [{ ...service, studio_id: "other" }])]) {
      expect(await loadPlanning(owner, studio, null, now, db)).toEqual({ ok: false });
    }
    expect(await loadPlanning(owner, studio, "unvalidated", now, database())).toEqual({ ok: false });
    mocks.appointments.mockResolvedValueOnce({ ok: false, reason: "too_many_appointments" });
    expect(await loadPlanning(owner, studio, null, now, database())).toEqual({ ok: false });
    mocks.appointments.mockRejectedValueOnce(new Error("private error"));
    expect(await loadPlanning(owner, studio, null, now, database())).toEqual({ ok: false });
  });
  it("limits the invitation sample to the selected studio and mature local dates", async () => {
    const db = database(1, [{ ...service, modality: "consultation" }]);
    const read = await loadPlanning(owner, studio, "t", now, db);
    expect(db.rpc).toHaveBeenCalledWith("waitlist_invitation_booking_counts", {
      p_studio_id: "studio", p_from: "2025-09-21T04:00:00.000Z", p_to: "2026-02-08T05:00:00.000Z",
    });
    expect(read).toMatchObject({ ok: true, intake: { linkedRate: null } });
  });
  it("saves the exact owner forecast and prices for comparison after the catalog changes", async () => {
    const visits = Array.from({length: 42}, (_,i) => ({
      ...appointment, status: "completed", startsAt: new Date(now.getTime() - (i+1)*172800000).toISOString(),
    }));
    mocks.appointments.mockResolvedValue({ok:true,rows:visits});
    const read = await loadPlanning(owner, studio, null, now, database(visits.length));
    if (!read.ok || !read.forecast) throw new Error("A complete forecast should be available");
    const file = JSON.stringify(read.forecast);
    expect(file).not.toContain("private-");
    expect(read.forecast.scenarios[0].value).toEqual(read.scenarios[0].value);
    const markup = renderToStaticMarkup(createElement(PlanningPanel, {read, capacity:null, waiting:null}));
    expect(markup).toContain("Save forecast");
    const score = scoreForecasts(JSON.parse(file), {studioId:studio.id,currency:"cad",today:"2026-04-08"},
      [{date:"2026-03-09",serviceId:"t",minutes:60,status:"completed"}]);
    expect(score?.[0].value?.actual).toBe(10000);
    expect(score?.[1].state).toBe("pending");
  });
  it("withholds monetary amounts if currency is unknown", async () => {
    mocks.currency.mockResolvedValue({ ok: false });
    const read = await loadPlanning(owner, studio, null, now, database());
    const text = renderToStaticMarkup(createElement(PlanningPanel, { read, capacity: null, waiting: null }));
    expect(text).toContain("1 h");
    expect(text).not.toContain("$");
  });
});
