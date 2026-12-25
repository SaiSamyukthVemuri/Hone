import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), fetch: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));

import { loadTimelineAttachments, type TimelineRow } from "@/app/(app)/clients/[id]/_profile/tabs/session-timeline-data";

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const studioId = id(1);
const clientId = id(2);
const sessionId = id(3);
const appointmentId = id(4);
const attemptId = id(5);
const rows: TimelineRow[] = [{
  id: sessionId, started_at: "2026-03-08T15:00:00Z",
  session: { id: sessionId, appointment_id: appointmentId } as never, appointment: null, showVisitPayments: true,
}];
const scope = { studioId, clientId, rows };
const card = { id: attemptId, session_id: sessionId, status: "succeeded", amount_cents: 5590, currency: "usd",
  stripe_payment_intent_id: "pi_test", charged_at: "2026-03-08T15:00:00Z", refund_status: null,
  refund_amount_cents: null, stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null,
};

function respond(data: Record<string, unknown[] | Response>) {
  mocks.fetch.mockImplementation(async (request: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const table = url.pathname.split("/").at(-1)!;
    expect(init?.method).toBe("GET");
    const result = data[table];
    if (result instanceof Response) return result.clone();
    if (!result) throw new Error(`Unexpected read of ${table}`);
    return Response.json(result);
  });
}

function filters(table: string): URLSearchParams | undefined {
  return mocks.fetch.mock.calls.map(([url]) => new URL(String(url)))
    .find((url) => url.pathname.endsWith(`/${table}`))?.searchParams;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.createClient.mockResolvedValue(createClient("https://timeline.example.test", "synthetic-key", {
    global: { fetch: mocks.fetch },
    auth: { autoRefreshToken: false, persistSession: false },
  }));
});

describe("treatment timeline attachment metadata", () => {
  it.each(["practitioner", "receptionist"])("never reads payment tables for a %s", async (viewerRole) => {
    respond({ treatment_images: [{ session_id: sessionId }, { session_id: sessionId }] });
    const result = await loadTimelineAttachments({ ...scope, viewerRole });
    expect(result.photos?.get(sessionId)).toBe(2);
    expect(result.payments).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(filters("treatment_images")?.get("studio_id")).toBe(`eq.${studioId}`);
    expect(filters("treatment_images")?.get("client_id")).toBe(`eq.${clientId}`);
    expect(filters("treatment_images")?.get("session_id")).toBe(`in.(${sessionId})`);
    expect(filters("treatment_images")?.get("deleted_at")).toBe("is.null");
  });

  it("uses the current verified card attempt and confirmed studio records with their historical currencies", async () => {
    respond({
      treatment_images: [],
      payment_charge_attempts: [card, { ...card, id: id(6), stripe_payment_intent_id: null }, { ...card, id: id(7), session_id: id(9) }],
      appointment_settlements: [],
      visit_external_payments: [
        { id: id(8), appointment_id: appointmentId, method: "paid_e_transfer", amount_cents: 2500, currency: "cad", state: "confirmed", note: "Private transfer reference" },
        { id: id(9), appointment_id: appointmentId, method: "paid_e_transfer", amount_cents: 2500, currency: "cad", state: "pending_confirmation" },
      ],
    });
    const result = await loadTimelineAttachments({ ...scope, viewerRole: "owner" });
    expect(result.payments?.cards?.get(sessionId)).toEqual([
      { id: attemptId, receipt: { source: "charge_attempt", id: attemptId }, amount: { cents: 5590, currency: "usd" }, label: "Original card payment" },
    ]);
    expect(result.payments?.visits?.get(appointmentId)).toEqual([
      { id: id(8), receipt: { source: "visit_external_payment", id: id(8) }, amount: { cents: 2500, currency: "cad" }, label: "Studio-recorded e-transfer" },
    ]);
    expect(filters("payment_charge_attempts")?.get("studio_id")).toBe(`eq.${studioId}`);
    expect(filters("payment_charge_attempts")?.get("client_id")).toBe(`eq.${clientId}`);
    expect(filters("payment_charge_attempts")?.get("stripe_livemode")).toBe("eq.true");
    expect(filters("payment_charge_attempts")?.get("status")).toBe("eq.succeeded");
    expect(filters("visit_external_payments")?.get("state")).toBe("eq.confirmed");
    expect(filters("visit_external_payments")?.get("studio_id")).toBe(`eq.${studioId}`);
    expect(filters("visit_external_payments")?.get("appointment_id")).toBe(`in.(${appointmentId})`);
    expect(filters("visit_external_payments")?.get("select")).toBe("id,appointment_id,method,amount_cents,currency,state");
    expect(filters("appointment_settlements")?.get("superseded_at")).toBe("is.null");
    expect(filters("appointment_settlements")?.get("select")).toBe("id,appointment_id,method,amount_cents,currency,superseded_at");
  });

  it("identifies a confirmed full card refund without relabeling the receipt amount as current money", async () => {
    respond({
      treatment_images: [],
      payment_charge_attempts: [{ ...card, refund_status: "succeeded", refund_amount_cents: 5590, stripe_refund_status: "succeeded" }],
      appointment_settlements: [], visit_external_payments: [],
    });
    const result = await loadTimelineAttachments({ ...scope, viewerRole: "owner" });
    expect(result.payments?.cards?.get(sessionId)?.[0]).toMatchObject({
      label: "Card payment refunded", amount: { cents: 5590, currency: "usd" }, receipt: { source: "charge_attempt", id: attemptId },
    });
  });

  it("refuses ambiguous overlapping legacy and split records, independently of photo and card availability", async () => {
    const payment = { id: id(8), appointment_id: appointmentId, method: "paid_cash", amount_cents: 2500, currency: "cad" };
    respond({
      treatment_images: Response.json({ code: "42501" }, { status: 403 }),
      payment_charge_attempts: [card],
      appointment_settlements: [{ ...payment, superseded_at: null }],
      visit_external_payments: [{ ...payment, id: id(9), state: "confirmed" }],
      visit_bills: [{ appointment_id: appointmentId, opening_settlement_id: null }],
    });
    const result = await loadTimelineAttachments({ ...scope, viewerRole: "owner" });
    expect(result.photos).toBeNull();
    expect(result.payments?.cards?.has(sessionId)).toBe(true);
    expect(result.payments?.visits).toBeNull();
  });

  it("shows a part payment and the balance collected after it, when the bill names that payment", async () => {
    const payment = { id: id(8), appointment_id: appointmentId, method: "paid_cash", amount_cents: 2500, currency: "cad" };
    respond({
      treatment_images: [], payment_charge_attempts: [],
      appointment_settlements: [{ ...payment, superseded_at: null }],
      visit_external_payments: [{ ...payment, id: id(9), amount_cents: 3000, state: "confirmed" }],
      visit_bills: [{ appointment_id: appointmentId, opening_settlement_id: id(8) }],
    });
    const result = await loadTimelineAttachments({ ...scope, viewerRole: "owner" });
    expect(result.payments?.visits?.get(appointmentId)?.map((p) => [p.id, p.amount?.cents])).toEqual([[id(8), 2500], [id(9), 3000]]);
  });
});
