import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), fetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));

import { loadOwnerRecordedPaymentReceipts } from "@/lib/billing/owner-recorded-payment-receipts";

const uid = (seed: number) => `10000000-0000-4000-8000-${String(seed).padStart(12, "0")}`;
const studioId = uid(1);
const clientId = uid(2);
const appointmentId = uid(3);
const paymentId = uid(4);
const owner = { viewer: { role: "owner" }, studioId, clientId };
const recorded = "2026-03-08T02:20:00.000Z";
const confirmed = "2026-03-08T15:00:00.000Z";
const payment = {
  id: paymentId, studio_id: studioId, appointment_id: appointmentId,
  appointment: { id: appointmentId, studio_id: studioId, client_id: clientId },
  method: "paid_e_transfer", amount_cents: 5000, currency: "cad", recorded_at: recorded,
};
const settledPayment = { ...payment, superseded_at: null };
const splitPayment = { ...payment, state: "confirmed", confirmed_at: confirmed, voided_at: null };

function respond(tables: Record<string, unknown[] | Response>) {
  mocks.fetch.mockImplementation(async (request: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const table = url.pathname.split("/").at(-1)!;
    expect(init?.method).toBe("GET");
    const rows = tables[table];
    if (rows instanceof Response) return rows.clone();
    if (!rows) throw new Error(`Unexpected query of ${table}`);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? rows.length);
    const data = rows.slice(offset, offset + limit);
    return Response.json(data, { headers: { "content-range": `${offset}-${offset + data.length - 1}/${rows.length}` } });
  });
}

function requests(table: string): URL[] {
  return mocks.fetch.mock.calls.map(([url]) => new URL(String(url)))
    .filter((url) => url.pathname.endsWith(`/${table}`));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createClient.mockResolvedValue(createClient("https://billing.test", "synthetic-key", {
    global: { fetch: mocks.fetch },
    auth: { autoRefreshToken: false, persistSession: false },
  }));
});

describe("owner list of recorded payment originals", () => {
  const recent = { ...owner, studioTimezone: "UTC", period: { kind: "recent" as const } };

  it("refuses other roles before any read", async () => {
    await expect(loadOwnerRecordedPaymentReceipts({ ...recent, viewer: { role: "practitioner" } })).resolves.toEqual({ ok: false, reason: "not_authorized" });
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("lists a waived fee with the payments, scoped to this studio and client", async () => {
    respond({ appointment_settlements: [{ ...settledPayment, method: "waived" }], visit_external_payments: [] });
    expect(await loadOwnerRecordedPaymentReceipts(recent)).toMatchObject({ ok: true, rows: [{ source: "settlement", method: "waived", amountCents: 5000 }] });
    const query = requests("appointment_settlements")[0]!.searchParams;
    expect(query.get("method")).toBe("in.(paid_cash,paid_e_transfer,paid_other_external,waived)");
    expect([query.get("studio_id"), query.get("appointment.client_id"), query.get("superseded_at")]).toEqual([`eq.${studioId}`, `eq.${clientId}`, "is.null"]);
  });

  it.each([{ state: "pending_confirmation", confirmed_at: null }, { voided_at: confirmed }, { amount_cents: 0 }, { method: "still_owes" },
    { appointment: { ...payment.appointment, client_id: uid(99) } }])("refuses an uncertain or out-of-scope row (%j)", async (change) => {
    respond({ appointment_settlements: [], visit_external_payments: [{ ...splitPayment, ...change }] });
    await expect(loadOwnerRecordedPaymentReceipts(recent)).resolves.toEqual({ ok: false, reason: "not_viewable" });
  });

  it("merges recent records from both sources by the evidence date, with references that distinguish the source", async () => {
    const otherAppointment = { ...payment.appointment, id: uid(11) };
    respond({
      appointment_settlements: [{ ...settledPayment, appointment_id: otherAppointment.id, appointment: otherAppointment }],
      visit_external_payments: [splitPayment],
    });
    const result = await loadOwnerRecordedPaymentReceipts(recent);
    expect(result.ok && result.rows.map(({ source, id }) => [source, id])).toEqual([
      ["visit_external_payment", paymentId], ["settlement", paymentId],
    ]);
    expect(requests("appointment_settlements")[0]?.searchParams.get("order")).toBe("recorded_at.desc,id.desc");
    expect(requests("visit_external_payments")[0]?.searchParams.get("order")).toBe("confirmed_at.desc,id.desc");
    expect(requests("visit_external_payments")[0]?.searchParams.get("limit")).toBe("10");
  });

  it("fails closed when the two sources claim the same visit", async () => {
    respond({ appointment_settlements: [settledPayment], visit_external_payments: [splitPayment] });
    await expect(loadOwnerRecordedPaymentReceipts(recent)).resolves.toEqual({ ok: false, reason: "not_viewable" });
  });

  it("paginates all rows and checks exact local dates across the clocks changing", async () => {
    const visits = Array.from({ length: 501 }, (_, i) => ({
      ...splitPayment, id: uid(100 + i), confirmed_at: i === 500 ? "2026-03-08T04:59:59Z" : confirmed,
    }));
    respond({ appointment_settlements: [], visit_external_payments: visits });
    const result = await loadOwnerRecordedPaymentReceipts({
      ...recent, studioTimezone: "America/Toronto",
      period: { kind: "custom", startLocal: "2026-03-08", endLocalExclusive: "2026-03-09" },
    });
    expect(result.ok && result.rows.length).toBe(500);
    const reads = requests("visit_external_payments");
    expect(reads.map((url) => url.searchParams.get("offset"))).toEqual(["0", "499"]);
    expect(reads[0]?.searchParams.getAll("confirmed_at")).toEqual(["not.is.null", "gte.2026-03-07T00:00:00Z", "lt.2026-03-10T00:00:00Z"]);
  });
});
