import { describe, it, expect, beforeEach, vi } from "vitest";
import { utcInstantFromLocal } from "@/lib/booking/tz";
const TZ = "America/Toronto";
const DAY = "2027-06-15";
const SPRING = "2027-03-14";
const FALL = "2027-11-07";
const FIRST_0130 = "2027-11-07T05:30:00.000Z";
const SECOND_0130 = "2027-11-07T06:30:00.000Z";
const localISO = (hhmm: string) => utcInstantFromLocal(DAY, hhmm, TZ).toISOString();
type St = {
  practitioner: { id: string; role: string };
  studio: {
    id: string;
    timezone: string;
    default_appointment_duration_minutes: number;
    buffer_minutes: number;
    practitioner_capacity_enabled?: boolean | null;
  };
  appt: Record<string, unknown> | null;
  slots: Array<{ start: string; end: string; startLabel: string }>;
  rpcResult: unknown;
  rpcError: { code?: string } | null;
  rpcCalls: Array<{ name: string; args: Record<string, unknown> }>;
};
const state: St = {
  practitioner: { id: "prac-1", role: "owner" },
  studio: { id: "studio-1", timezone: TZ, default_appointment_duration_minutes: 60, buffer_minutes: 0 },
  appt: null,
  slots: [],
  rpcResult: [{ result: "moved", new_starts_at: localISO("10:00"), new_ends_at: localISO("11:00") }],
  rpcError: null,
  rpcCalls: [],
};
const h = vi.hoisted(() => ({ getAvailableSlots: vi.fn(), notify: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: vi.fn(async () => ({
    practitioner: state.practitioner,
    studio: state.studio,
  })),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.maybeSingle = async () => ({ data: state.appt });
    return {
      from: () => chain,
      rpc: async (name: string, args: Record<string, unknown>) => {
        state.rpcCalls.push({ name, args });
        return state.rpcError ? { data: null, error: state.rpcError } : { data: state.rpcResult, error: null };
      },
    };
  },
}));
vi.mock("@/lib/booking/slots", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, getAvailableSlots: h.getAvailableSlots };
});
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://test.example" }));
vi.mock("@/lib/email/notify-appointment-moved", () => ({ notifyAppointmentMoved: h.notify }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { moveAppointmentAction } from "@/app/(app)/calendar/move-appointment-actions";
const APPT_ID = "11111111-1111-1111-1111-111111111111";
const EXPECT_START = localISO("09:00");
const EXPECT_END = localISO("10:00");
function baseMove(over: Record<string, unknown> = {}) {
  return {
    appointmentId: APPT_ID,
    expectedStartsAt: EXPECT_START,
    expectedEndsAt: EXPECT_END,
    localDate: DAY,
    localTime: "03:00",
    mode: "custom_time" as const,
    outsideAvailabilityConfirmed: true,
    ...over,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  state.practitioner = { id: "prac-1", role: "owner" };
  state.appt = { id: APPT_ID, status: "confirmed", starts_at: EXPECT_START, client_id: "client-1", duration_minutes: 60, practitioner_id: "pr-1" };
  state.slots = [];
  state.rpcResult = [{ result: "moved", new_starts_at: SECOND_0130, new_ends_at: "2027-11-07T07:30:00.000Z" }];
  state.rpcError = null;
  state.rpcCalls = [];
  h.getAvailableSlots.mockImplementation(async () => state.slots);
  h.notify.mockImplementation(async () => "sent");
});

// Daylight saving policy (17 Dec 2026): a skipped time is refused with alternatives; a repeated time is
// resolved only by an explicit choice, and the chosen instant is the one stored.
describe("moving an appointment across a clock change", () => {
  it("refuses a custom time the clocks skip, offering the times either side, and stores nothing", async () => {
    const res = await moveAppointmentAction(baseMove({ localDate: SPRING, localTime: "02:30" }));
    expect(res).toMatchObject({ ok: false, error: "2:30 AM doesn't exist on Mar 14, 2027: the clocks go forward. Choose 1:30 AM or 3:30 AM." });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("refuses a repeated custom time until one occurrence is chosen", async () => {
    const res = await moveAppointmentAction(baseMove({ localDate: FALL, localTime: "01:30" }));
    expect(res).toMatchObject({ ok: false });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("stores the chosen second occurrence of a repeated custom time", async () => {
    const res = await moveAppointmentAction(baseMove({ localDate: FALL, localTime: "01:30", occurrence: "second" }));
    expect(res.ok).toBe(true);
    expect(state.rpcCalls[0].args.p_new_starts_at).toBe(SECOND_0130);
  });

  it("an offered slot in the second occurrence of the repeated hour is booked at that instant, not the first", async () => {
    state.slots = [
      { start: FIRST_0130, end: "2027-11-07T06:30:00.000Z", startLabel: "1:30 AM" },
      { start: SECOND_0130, end: "2027-11-07T07:30:00.000Z", startLabel: "1:30 AM" },
    ];
    const res = await moveAppointmentAction(baseMove({ mode: "available_slot", localDate: FALL, localTime: undefined, slotStartsAt: SECOND_0130 }));
    expect(res.ok).toBe(true);
    expect(state.rpcCalls[0].args.p_new_starts_at).toBe(SECOND_0130);
  });

  it("an available-slot move to an instant that was not offered is refused", async () => {
    state.slots = [{ start: FIRST_0130, end: "2027-11-07T06:30:00.000Z", startLabel: "1:30 AM" }];
    const res = await moveAppointmentAction(baseMove({ mode: "available_slot", localDate: FALL, localTime: undefined, slotStartsAt: SECOND_0130 }));
    expect(res).toMatchObject({ ok: false, code: "conflict" });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("an offered slot whose start carries seconds (a reservation boundary) is booked at its minute", async () => {
    const tenAm = "2027-06-15T14:00:00.000Z";
    state.slots = [{ start: "2027-06-15T14:00:30.000Z", end: "2027-06-15T15:00:30.000Z", startLabel: "10:00 AM" }];
    const res = await moveAppointmentAction(baseMove({ mode: "available_slot", localDate: DAY, localTime: undefined, slotStartsAt: "2027-06-15T14:00:30.000Z" }));
    expect(res.ok).toBe(true);
    expect(state.rpcCalls[0].args.p_new_starts_at).toBe(tenAm);
  });

  it("an offered slot in the repeated hour that carries seconds keeps the occurrence that was picked", async () => {
    const slot = "2027-11-07T06:30:30.000Z";
    state.slots = [{ start: slot, end: "2027-11-07T07:30:30.000Z", startLabel: "1:30 AM" }];
    const res = await moveAppointmentAction(baseMove({ mode: "available_slot", localDate: FALL, localTime: undefined, slotStartsAt: slot }));
    expect(res.ok).toBe(true);
    expect(state.rpcCalls[0].args.p_new_starts_at).toBe(SECOND_0130);
  });

  it("refuses a date that is not on the calendar", async () => {
    expect(await moveAppointmentAction(baseMove({ localDate: "2027-02-30" }))).toMatchObject({ ok: false, error: "Choose a valid future time." });
    expect(state.rpcCalls).toHaveLength(0);
  });
});
