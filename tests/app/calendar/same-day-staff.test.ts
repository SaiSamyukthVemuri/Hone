import { beforeEach, describe, expect, it, vi } from "vitest";
import { utcInstantFromLocal } from "@/lib/booking/tz";

const TZ = "America/Toronto";
const DAY = "2099-03-10";
const NEXT_DAY = "2099-03-11";
const at = (day: string, hhmm: string) => utcInstantFromLocal(day, hhmm, TZ).toISOString();
const APPT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

const s = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  rlsReads: [] as Array<Record<string, unknown>>,
  rpc: vi.fn(),
  appt: null as Record<string, unknown> | null,
  slotStart: "",
  cardMode: null as "test" | null,
  cardVerified: true,
}));

vi.mock("@/lib/booking/verify-saved-card", () => ({ verifySavedBookingCard: async () => s.cardVerified }));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions/observe-permission", () => ({ observePermission: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "prac-a", role: "owner", active: true },
    studio: { id: "studio-1", name: "Synthetic Studio", timezone: "America/Toronto", default_appointment_duration_minutes: 60, buffer_minutes: 0, booking_all_card_mode: s.cardMode, time_format_preference: "24h" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      const filters: Record<string, unknown> = { table };
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (k: string, v: unknown) => { filters[k] = v; return q; },
        or: () => q,
        gte: () => q,
        lt: () => q,
        order: () => q,
        limit: async () => {
          s.rlsReads.push(filters);
          return { data: table === "appointments" ? s.rows : [], error: null };
        },
        maybeSingle: async () => {
          if (table === "services") return { data: { id: "svc", name: "Synthetic service", default_duration_minutes: 45 }, error: null };
          if (table === "clients") return { data: { id: "client-1", name: "Synthetic Client", email: "client@example.test", phone: null }, error: null };
          return { data: null, error: null };
        },
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = () => q;
    q.maybeSingle = async () => ({ data: s.appt, error: null });
    return { from: () => q, rpc: s.rpc };
  },
}));
vi.mock("@/lib/booking/slots", async (orig) => ({
  ...(await orig<object>()),
  getAvailableSlots: async () => [{ start: s.slotStart, end: s.slotStart, startLabel: "" }],
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://synthetic.example.test" }));
vi.mock("@/lib/email/notify-appointment-moved", () => ({ notifyAppointmentMoved: async () => "sent" }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));

const { bookAppointmentForClientAction } = await import("@/app/(app)/calendar/actions");
const { moveAppointmentAction } = await import("@/app/(app)/calendar/move-appointment-actions");

function bookForm(startsAt: string, extra: Record<string, string> = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ client_id: "client-1", service_id: "svc", starts_at: startsAt, ...extra })) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  s.rows = [];
  s.rlsReads.length = 0;
  s.cardMode = null;
  s.cardVerified = true;
  s.rpc.mockReset().mockImplementation(async (fn: string) =>
    fn === "create_internal_appointment_v2"
      ? { data: [{ result: "created", appointment_id: "new-appt" }], error: null }
      : { data: [{ result: "moved", new_starts_at: at(NEXT_DAY, "14:00"), new_ends_at: at(NEXT_DAY, "15:00") }], error: null },
  );
  s.appt = { id: APPT_ID, status: "confirmed", starts_at: at(DAY, "09:00"), client_id: "client-1", duration_minutes: 60, practitioner_id: "prac-a", service_id: "svc" };
});

describe("HON-301 staff booking", () => {
  it("warns with both times, durations and the service staff already see, and does not book", async () => {
    s.slotStart = at(DAY, "15:00");
    s.rows = [{ id: OTHER_ID, starts_at: at(DAY, "09:00"), duration_minutes: 60, status: "confirmed", service: { name: "Synthetic service" } }];
    const out = await bookAppointmentForClientAction(bookForm(at(DAY, "15:00")));
    expect(out).toMatchObject({
      ok: false,
      code: "same_day",
      sameDay: {
        localDate: DAY,
        timeFormat: "24h",
        proposed: { startsAt: at(DAY, "15:00"), durationMinutes: 45 },
        existing: [{ startsAt: at(DAY, "09:00"), durationMinutes: 60, serviceName: "Synthetic service" }],
      },
    });
    expect(s.rpc).not.toHaveBeenCalledWith("create_internal_appointment_v2", expect.anything());
  });

  it("Keep both books", async () => {
    s.slotStart = at(DAY, "15:00");
    s.rows = [{ id: OTHER_ID, starts_at: at(DAY, "09:00"), duration_minutes: 60, status: "confirmed" }];
    const warned = await bookAppointmentForClientAction(bookForm(at(DAY, "15:00")));
    if (warned.ok || warned.code !== "same_day") throw new Error("expected a warning");
    const out = await bookAppointmentForClientAction(bookForm(at(DAY, "15:00"), { same_day_ack: warned.sameDay.ack }));
    expect(out).toMatchObject({ ok: true });
    expect(s.rpc).toHaveBeenCalledWith("create_internal_appointment_v2", expect.anything());
  });

  it("reads through the staff member's own RLS session, for this client and studio", async () => {
    s.slotStart = at(DAY, "15:00");
    await bookAppointmentForClientAction(bookForm(at(DAY, "15:00")));
    expect(s.rlsReads).toContainEqual(expect.objectContaining({ table: "appointments", studio_id: "studio-1", client_id: "client-1", status: "confirmed" }));
  });

  it("the outside-hours booking warns too (owner override does not skip the check)", async () => {
    s.rows = [{ id: OTHER_ID, starts_at: at(DAY, "09:00"), duration_minutes: 60, status: "confirmed" }];
    const out = await bookAppointmentForClientAction(bookForm(at(DAY, "21:00"), { allow_outside_availability: "true" }));
    expect(out).toMatchObject({ ok: false, code: "same_day" });
  });
});

describe("HON-301 staff booking at a studio that needs a saved card", () => {
  beforeEach(() => {
    s.cardMode = "test";
    s.slotStart = at(DAY, "15:00");
    s.rows = [{ id: OTHER_ID, starts_at: at(DAY, "09:00"), duration_minutes: 60, status: "confirmed" }];
  });

  it("refuses for the card before asking about the same day, so nobody answers a question for nothing", async () => {
    s.cardVerified = false;
    const out = await bookAppointmentForClientAction(bookForm(at(DAY, "15:00")));
    expect(out).toEqual({ ok: false, error: expect.stringContaining("Could not verify an authorized card") });
    expect(s.rlsReads).toHaveLength(0);
  });

  it("asks once the card is verified", async () => {
    expect(await bookAppointmentForClientAction(bookForm(at(DAY, "15:00")))).toMatchObject({ ok: false, code: "same_day" });
  });
});

describe("HON-301 calendar move", () => {
  const move = (localDate: string, localTime: string, extra: Record<string, unknown> = {}) =>
    moveAppointmentAction({
      appointmentId: APPT_ID,
      expectedStartsAt: at(DAY, "09:00"),
      expectedEndsAt: at(DAY, "10:00"),
      localDate,
      localTime,
      mode: "custom_time",
      outsideAvailabilityConfirmed: true,
      ...extra,
    });

  it("moving onto a day with another appointment warns and does not move", async () => {
    s.rows = [{ id: OTHER_ID, starts_at: at(NEXT_DAY, "10:00"), duration_minutes: 30, status: "confirmed" }];
    const out = await move(NEXT_DAY, "14:00");
    expect(out).toMatchObject({
      ok: false,
      code: "same_day",
      sameDay: { proposed: { startsAt: at(NEXT_DAY, "14:00"), durationMinutes: 60 }, existing: [{ startsAt: at(NEXT_DAY, "10:00"), durationMinutes: 30 }] },
    });
    expect(s.rpc).not.toHaveBeenCalled();
  });

  it("Keep both moves it", async () => {
    s.rows = [{ id: OTHER_ID, starts_at: at(NEXT_DAY, "10:00"), duration_minutes: 30, status: "confirmed" }];
    const warned = await move(NEXT_DAY, "14:00");
    if (warned.ok || warned.code !== "same_day") throw new Error("expected a warning");
    expect(await move(NEXT_DAY, "14:00", { sameDayAck: warned.sameDay.ack })).toMatchObject({ ok: true });
    expect(s.rpc).toHaveBeenCalledWith("move_or_reassign_appointment", expect.anything());
  });

  it("the appointment being moved never counts against itself", async () => {
    s.rows = [{ id: APPT_ID, starts_at: at(DAY, "09:00"), duration_minutes: 60, status: "confirmed" }];
    expect(await move(DAY, "07:00").then((r) => r.ok || r.code)).not.toBe("same_day");
  });

  it("a move within the same day does not re-warn about appointments already on that day", async () => {
    s.rows = [{ id: OTHER_ID, starts_at: at(DAY, "16:00"), duration_minutes: 30, status: "confirmed" }];
    expect(await move(DAY, "13:00")).toMatchObject({ ok: true });
  });

  it("cancelled appointments on the target day never warn", async () => {
    s.rows = [{ id: OTHER_ID, starts_at: at(NEXT_DAY, "10:00"), duration_minutes: 30, status: "cancelled" }];
    expect(await move(NEXT_DAY, "14:00")).toMatchObject({ ok: true });
  });
});
