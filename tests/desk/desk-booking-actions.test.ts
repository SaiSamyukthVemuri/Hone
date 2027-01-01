import { beforeEach, describe, expect, it, vi } from "vitest";
const { guard, rpc, refresh, card, schedule } = vi.hoisted(() => ({ schedule: vi.fn(), card: vi.fn(), guard: vi.fn(), rpc: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/booking/verify-saved-card", () => ({ verifyDeskBookingCard: card }));
vi.mock("@/lib/desk/guard", () => ({ requireReceptionistWithStudio: guard }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  rpc: (name: string, args?: unknown) => name === "receptionist_calendar_v2" ? schedule(args) : args === undefined ? rpc(name) : rpc(name, args),
}) }));
vi.mock("next/cache", () => ({ revalidatePath: refresh }));
import {
  bookDeskOpeningAction, findDeskOpeningsAction, getDeskBookingOptionsAction, searchDeskBookingClientsAction,
} from "@/app/(desk)/desk/booking-actions";
const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const studioId = id(1);
const serviceId = id(2);
const practitionerId = id(3);
const clientId = id(4);
const start = "2099-01-05T18:00:00.000Z";
const end = "2099-01-05T18:45:00.000Z";
const request = { studioId, serviceId, practitionerId, clientId, start, end };
const dates = { studioId, serviceId, practitionerIds: [practitionerId], earliest: "00:00", latestEnd: null, fromDate: "2099-01-05", toDate: "2099-01-06" };
beforeEach(() => {
  vi.resetAllMocks();
  card.mockResolvedValue(true);
  schedule.mockResolvedValue({ data: [], error: null });
  guard.mockResolvedValue({ studioId, receptionistId: id(6) });
});
describe("receptionist booking", () => {
  it("blocks unverified cards before scheduling and checks only the authenticated studio", async () => {
    card.mockResolvedValue(false);
    expect((await bookDeskOpeningAction({ ...request, studioId: id(8) })).ok).toBe(false);
    expect(card).not.toHaveBeenCalled();
    expect((await bookDeskOpeningAction(request)).ok).toBe(false);
    expect(card).toHaveBeenCalledExactlyOnceWith({ studioId, receptionistId: id(6) }, request);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reads only the permitted booking options and validated studio clock", async () => {
    rpc.mockImplementation(async (name: string) => ({ error: null, data: name === "receptionist_studio_timezone"
      ? "America/Toronto" : [{ id: serviceId, name: "Electrolysis", duration_minutes: 45, kind: "service", price: "SECRET" },
        { id: practitionerId, name: "Maya", kind: "practitioner", email: "PRIVATE" }] }));
    expect(await getDeskBookingOptionsAction()).toEqual({
      ok: true, studioId, timezone: "America/Toronto", services: [{ id: serviceId, name: "Electrolysis", durationMinutes: 45 }],
      practitioners: [{ id: practitionerId, name: "Maya" }],
    });
    expect(rpc).toHaveBeenCalledWith("receptionist_booking_options", { p_studio_id: studioId });
    expect(rpc).toHaveBeenCalledWith("receptionist_studio_timezone", { p_studio_id: studioId });
  });
  it("returns the scoped operational name and a masked contact hint from the versioned booking lookup", async () => {
    const rows = [
      { client_id: clientId, display_name: "Avery Rowan", contact_hint: "•••@ex…est · •••1111", phone: "555-222-1111", email: "avery@example.test" },
      { client_id: id(5), display_name: "Avery Walker", contact_hint: "•••@ex…est", phone: null, email: "avery2@example.test" },
    ];
    rpc.mockResolvedValue({ data: rows, error: null });
    const result = await searchDeskBookingClientsAction({ studioId, query: "avery" });
    expect(result).toEqual({ ok: true, clients: [
      { id: clientId, displayName: "Avery Rowan", contactHint: "•••@ex…est · •••1111" },
      { id: id(5), displayName: "Avery Walker", contactHint: "•••@ex…est" },
    ] });
    expect(rpc).toHaveBeenCalledWith("receptionist_booking_clients_v3", { p_studio_id: studioId, p_limit: 11, p_query: "avery" });
    expect(JSON.stringify(result)).not.toMatch(/555-222-1111|avery@example\.test/);
  });
  it("shows no hint rather than reading a raw contact value when the database sends none", async () => {
    rpc.mockResolvedValue({ data: [{ client_id: clientId, display_name: "Name on file", phone: "555-222-1111", email: "avery@example.test" }], error: null });
    expect(await searchDeskBookingClientsAction({ studioId, query: "avery" })).toEqual({ ok: true, clients: [{ id: clientId, displayName: "Name on file", contactHint: "" }] });
  });
  it("requires a narrower client search when the matching set cannot be fully disambiguated", async () => {
    rpc.mockResolvedValue({ data: Array.from({ length: 11 }, (_, i) => ({ client_id: id(i + 11), display_name: "Taylor", name_on_file: false })), error: null });
    expect((await searchDeskBookingClientsAction({ studioId, query: "Taylor" })).ok).toBe(false);
  });
  it("maps a selected opening, its precise instant, and whether the result was limited", async () => {
    rpc.mockResolvedValue({ data: [{ local_date: dates.fromDate, local_time: "13:00", practitioner_name: "Maya", practitioner_id: practitionerId,
      starts_at: start, ends_at: end, has_more: true, private_field: "PRIVATE" }], error: null });
    expect(await findDeskOpeningsAction(dates)).toEqual({ ok: true, limited: true, openings: [{
      date: dates.fromDate, localTime: "13:00", practitionerName: "Maya", practitionerId, serviceId, start, end,
    }] });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("receptionist_find_openings_v2", {
      p_studio_id: studioId, p_service_id: serviceId, p_practitioner_ids: [practitionerId], p_from_date: dates.fromDate, p_to_date: dates.toDate, p_earliest: "00:00", p_latest_end: null,
    });
    expect(refresh).not.toHaveBeenCalled();
  });
  it("sends a single scoped proof on the guarded RPC without exposing it in the result", async () => {
    card.mockResolvedValueOnce(id(7));
    const setHeader = vi.fn();
    rpc.mockReturnValueOnce({ setHeader, data: [{ result: "created", appointment_id: id(9) }] });
    expect(await bookDeskOpeningAction(request)).toEqual({ ok: true });
    expect(setHeader).toHaveBeenCalledExactlyOnceWith("x-hone-card-proof", id(7));
  });
  it("submits the displayed service, practitioner, start and end to the single guarded write", async () => {
    rpc.mockResolvedValue({ data: [{ result: "created", appointment_id: id(9) }], error: null });
    expect(await bookDeskOpeningAction(request)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("receptionist_book_opening", {
      p_studio_id: studioId, p_client_id: clientId, p_service_id: serviceId, p_practitioner_id: practitionerId,
      p_start: start, p_expected_end: end,
    });
    expect(refresh).toHaveBeenCalledWith("/desk");
  });
  it("tells the desk that an archived client has to be unarchived first", async () => {
    rpc.mockResolvedValue({ data: [{ result: "invalid_client", appointment_id: null }], error: null });
    expect(await bookDeskOpeningAction(request)).toEqual({
      ok: false, error: "This client is archived or no longer available. Ask a practitioner to unarchive them first, or find the client again.",
    });
  });
  it("rejects a stale studio, over-wide date range or malformed dates before any RPC", async () => {
    expect((await bookDeskOpeningAction({ ...request, studioId: id(8) })).ok).toBe(false);
    expect((await findDeskOpeningsAction({ ...dates, toDate: "2099-01-13" })).ok).toBe(false);
    expect((await searchDeskBookingClientsAction({ studioId: id(8), query: "Avery" })).ok).toBe(false);
    expect((await findDeskOpeningsAction({ ...dates, earliest: "12:00", latestEnd: "12:00" })).ok).toBe(false);
    expect((await findDeskOpeningsAction({ ...dates, practitionerIds: [] })).ok).toBe(false);
    expect((await bookDeskOpeningAction({ ...request, start: "2099-01-05T13:00:00" })).ok).toBe(false);
    expect((await searchDeskBookingClientsAction({ studioId, query: "" })).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("does not disclose unreadable or inconsistent projections as free slots", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { details: "SENSITIVE" } })
      .mockResolvedValueOnce({ data: [{}], error: null });
    const first = await findDeskOpeningsAction(dates);
    expect(first.ok).toBe(false);
    expect(JSON.stringify(first)).not.toContain("SENSITIVE");
    expect((await findDeskOpeningsAction(dates)).ok).toBe(false);
  });
  it("distinguishes conflicts and an uncertain response without rerunning the writer", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "23P01" } })
      .mockResolvedValueOnce({ data: [{ result: "opening_unavailable" }], error: null })
      .mockRejectedValueOnce(new Error("PRIVATE"));
    const stale = { ok: false, error: "That opening is no longer available. Search for another time." };
    expect(await bookDeskOpeningAction(request)).toEqual(stale);
    expect(await bookDeskOpeningAction(request)).toEqual(stale);
    expect(await bookDeskOpeningAction(request)).toEqual({
      ok: false, error: "We couldn’t confirm whether this booking was saved. Check the desk schedule before trying again.",
    });
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("returns an actionable refusal without revealing payment details or retrying", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "HB071", message: "private details" } });
    expect(await bookDeskOpeningAction(request)).toEqual({
      ok: false, error: "Ask the client to authorize a card in their portal before booking. No appointment was created.",
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("checks membership on every entry, even if a caller bypasses the page", async () => {
    guard.mockRejectedValue(new Error("no desk membership"));
    for (const call of [() => getDeskBookingOptionsAction(), () => bookDeskOpeningAction(request),
      () => findDeskOpeningsAction(dates), () => searchDeskBookingClientsAction({ studioId, query: "Avery" })]) {
      await expect(call()).rejects.toThrow("no desk membership");
    }
    expect(guard).toHaveBeenCalledTimes(4);
    expect(rpc).not.toHaveBeenCalled();
  });
  describe("a client already booked that day", () => {
    const visit = (over: object = {}) => ({
      appointment_id: id(20), client_id: clientId, status: "confirmed", starts_at: "2099-01-05T14:00:00+00:00",
      duration_minutes: 30, service_name: "Laser", display_name: "Avery Rowan", studio_timezone: "America/Toronto", ...over,
    });
    const created = { data: [{ result: "created", appointment_id: id(9) }], error: null };

    it("warns with that client's visits only, before the write", async () => {
      schedule.mockResolvedValue({ error: null, data: [visit({ appointment_id: id(21), client_id: id(5), service_name: "OTHER CLIENT" }), visit()] });
      const result = await bookDeskOpeningAction(request);
      expect(result).toMatchObject({ ok: false, sameDay: {
        localDate: "2099-01-05", timezone: "America/Toronto", proposed: { startsAt: start, durationMinutes: 45 },
        existing: [{ startsAt: "2099-01-05T14:00:00.000Z", durationMinutes: 30, serviceName: "Laser" }],
      } });
      expect(JSON.stringify(result)).not.toMatch(/OTHER CLIENT|Avery/);
      expect(schedule).toHaveBeenCalledExactlyOnceWith({ p_studio_id: studioId, p_from: "2099-01-04T17:00:00.000Z", p_to: "2099-01-06T19:00:00.000Z" });
      expect(rpc).not.toHaveBeenCalled();
    });
    it("refuses for the card before asking about the same day", async () => {
      card.mockResolvedValue(false);
      schedule.mockResolvedValue({ error: null, data: [visit()] });
      expect(await bookDeskOpeningAction(request)).toMatchObject({ ok: false, error: expect.stringContaining("Could not verify an authorized card") });
      expect(schedule).not.toHaveBeenCalled();
    });
    it("books the repeat visit once the receptionist keeps both", async () => {
      schedule.mockResolvedValue({ error: null, data: [visit()] });
      rpc.mockResolvedValue(created);
      const warned = await bookDeskOpeningAction(request);
      const ack = warned.ok ? "" : warned.sameDay?.ack;
      expect(await bookDeskOpeningAction({ ...request, sameDayAck: ack })).toEqual({ ok: true });
      expect(rpc).toHaveBeenCalledTimes(1);
    });
    it("books without a warning when the other visit is cancelled, on another studio day, or another client's", async () => {
      rpc.mockResolvedValue(created);
      schedule.mockResolvedValue({ error: null, data: [
        visit({ status: "cancelled" }), visit({ starts_at: "2099-01-06T14:00:00+00:00" }), visit({ client_id: id(5) }),
      ] });
      expect(await bookDeskOpeningAction(request)).toEqual({ ok: true });
    });
    it("books as before when the schedule cannot be read", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      rpc.mockResolvedValue(created);
      schedule.mockResolvedValueOnce({ data: null, error: { code: "57014", message: "PRIVATE" } }).mockRejectedValueOnce(new Error("PRIVATE"));
      expect(await bookDeskOpeningAction(request)).toEqual({ ok: true });
      expect(await bookDeskOpeningAction(request)).toEqual({ ok: true });
      expect(JSON.stringify(log.mock.calls)).toContain("same_day_check_read_failed");
      expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE");
      log.mockRestore();
    });
  });
});
