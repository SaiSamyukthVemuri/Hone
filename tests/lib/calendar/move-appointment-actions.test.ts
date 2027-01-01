import { describe, it, expect, beforeEach, vi } from "vitest";
import { utcInstantFromLocal } from "@/lib/booking/tz";
const TZ = "America/Toronto";
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
  .format(new Date(Date.now() + 120 * 86_400_000));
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
const h = vi.hoisted(() => ({ getAvailableSlots: vi.fn(), notify: vi.fn(), schedule: vi.fn() }));
vi.mock("@/lib/sms/appointment-change-jobs", () => ({ scheduleAppointmentChangeSms: h.schedule }));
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
import { moveAppointmentAction, loadMoveSlotsAction } from "@/app/(app)/calendar/move-appointment-actions";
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
  state.studio.practitioner_capacity_enabled = undefined;
  state.practitioner = { id: "prac-1", role: "owner" };
  state.appt = { id: APPT_ID, status: "confirmed", starts_at: EXPECT_START, client_id: "client-1", duration_minutes: 60, practitioner_id: "pr-1" };
  state.slots = [
    { start: localISO("10:00"), end: localISO("11:00"), startLabel: "10:00 AM" },
    { start: localISO("14:00"), end: localISO("15:00"), startLabel: "2:00 PM" },
  ];
  state.rpcResult = [{ result: "moved", new_starts_at: localISO("03:00"), new_ends_at: localISO("04:00") }];
  state.rpcError = null;
  state.rpcCalls = [];
  h.getAvailableSlots.mockImplementation(async () => state.slots);
  h.notify.mockImplementation(async () => "sent");
});
describe("custom_time — owner authorization", () => {
  it.each(["moved", "moved_and_reassigned", "reassigned", "stale_appointment"])(
    "queues only committed time changes and keeps the email result for %s", async (result) => {
      state.rpcResult = [{ result, new_starts_at: localISO("03:00"), new_ends_at: localISO("04:00") }];
      if (result !== "stale_appointment") h.notify.mockResolvedValueOnce("degraded");
      const response = await moveAppointmentAction(baseMove());
      const changed = result === "moved" || result === "moved_and_reassigned";
      expect(h.schedule).toHaveBeenCalledTimes(changed ? 1 : 0);
      if (changed) expect(h.schedule).toHaveBeenCalledWith(expect.anything(), state.studio.id, APPT_ID);
      if (result === "stale_appointment") {
        expect(response).toMatchObject({ ok: false, code: "stale" });
        expect(h.notify).not.toHaveBeenCalled();
      } else {
        expect(response).toMatchObject({ ok: true, notificationStatus: "degraded" });
        expect(h.notify).toHaveBeenCalledTimes(1);
      }
    },
  );
  it.each([
    ["degraded", "moved", "Appointment moved. We couldn’t confirm that the client’s email went out. Please check that they know."],
    ["degraded", "reassigned", "Appointment reassigned. We couldn’t confirm that the client’s email went out. Please check that they know."],
    ["no_address", "moved", "Appointment moved. There is no confirmed email address for this client, so no email went out. Please let them know yourself."],
    ["sent", "moved", "Appointment moved."],
  ])("keeps the move and words a %s email after %s truthfully", async (status, result, message) => {
    state.rpcResult = [{ result, new_starts_at: localISO("03:00"), new_ends_at: localISO("04:00") }];
    h.notify.mockResolvedValueOnce(status);
    expect(await moveAppointmentAction(baseMove())).toMatchObject({ ok: true, notificationStatus: status, message });
  });
  it("tells staff truthfully that a closed notice sent no new email", async () => {
    h.notify.mockResolvedValueOnce("closed");
    expect(await moveAppointmentAction(baseMove())).toMatchObject({
      ok: true, notificationStatus: "closed",
      message: "Appointment moved. No new email went to the client. One may already have been sent, or this change can’t be emailed.",
    });
  });
  it("owner can move to a future outside-hours custom time (RPC called, ID preserved)", async () => {
    const res = await moveAppointmentAction(baseMove());
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.appointmentId).toBe(APPT_ID);
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0].name).toBe("move_or_reassign_appointment");
    expect(state.rpcCalls[0].args.p_new_starts_at).toBe(localISO("03:00"));
    expect(h.getAvailableSlots).not.toHaveBeenCalled();
  });
  it("non-owner cannot use custom_time; RPC is never called", async () => {
    state.practitioner = { id: "prac-2", role: "practitioner" };
    const res = await moveAppointmentAction(baseMove());
    expect(res).toEqual({ ok: false, error: "Only the studio owner can move appointments outside regular availability." });
    expect(state.rpcCalls).toHaveLength(0);
  });
  it("ignores a browser-forged isOwner/role/studioId — server role is authoritative", async () => {
    state.practitioner = { id: "prac-2", role: "practitioner" };
    const res = await moveAppointmentAction(
      baseMove({ isOwner: true, role: "owner", canUseCustomTime: true, studioId: "other", practitionerId: "x" } as never),
    );
    expect(res.ok).toBe(false);
    expect(state.rpcCalls).toHaveLength(0);
  });
  it("custom_time without acknowledgement is rejected; RPC not called", async () => {
    const res = await moveAppointmentAction(baseMove({ outsideAvailabilityConfirmed: false }));
    expect(res).toEqual({ ok: false, error: "Confirm that you want to override regular availability." });
    expect(state.rpcCalls).toHaveLength(0);
  });
  it("unknown mode is rejected", async () => {
    const res = await moveAppointmentAction(baseMove({ mode: "sneaky" as never }));
    expect(res).toEqual({ ok: false, error: "Invalid request." });
    expect(state.rpcCalls).toHaveLength(0);
  });
  it("past custom time is rejected", async () => {
    const res = await moveAppointmentAction(baseMove({ localDate: "2020-01-02", localTime: "10:00" }));
    expect(res).toEqual({ ok: false, error: "Choose a valid future time." });
    expect(state.rpcCalls).toHaveLength(0);
  });
  it("malformed date / time are rejected", async () => {
    expect(await moveAppointmentAction(baseMove({ localDate: "2027-6-15" }))).toEqual({ ok: false, error: "Invalid request." });
    expect(await moveAppointmentAction(baseMove({ localTime: "9:00" }))).toEqual({ ok: false, error: "Invalid request." });
    expect(state.rpcCalls).toHaveLength(0);
  });
  it("forwards optimistic-concurrency endpoints and maps a stale RPC outcome", async () => {
    state.rpcResult = [{ result: "stale_appointment" }];
    const res = await moveAppointmentAction(baseMove());
    expect(res).toMatchObject({ ok: false, code: "stale" });
    expect(state.rpcCalls[0].args.p_expected_starts_at).toBe(EXPECT_START);
    expect(state.rpcCalls[0].args.p_expected_ends_at).toBe(EXPECT_END);
  });
  it("maps a 23P01 exclusion violation to the overlap copy (appointment unchanged)", async () => {
    state.rpcError = { code: "23P01" };
    const res = await moveAppointmentAction(baseMove());
    expect(res).toEqual({ ok: false, code: "conflict", error: "This time overlaps another appointment or a block. Choose a different time." });
  });
  it("keeps the generic conflict copy for an HB001 buffer refusal", async () => {
    state.rpcError = { code: "HB001" };
    const res = await moveAppointmentAction(baseMove());
    expect(res).toEqual({ ok: false, code: "conflict", error: "That time is no longer available. Choose another time." });
  });
});
describe("available_slot — server-side membership verification", () => {
  const avail = (over: Record<string, unknown> = {}) =>
    baseMove({ mode: "available_slot", outsideAvailabilityConfirmed: false, localTime: "10:00", ...over });
  it("recomputes the offered slots server-side with the own-reservation exclusion", async () => {
    await moveAppointmentAction(avail());
    expect(h.getAvailableSlots).toHaveBeenCalledTimes(1);
    const call = h.getAvailableSlots.mock.calls[0];
    expect(call[4]).toEqual({ sourceKind: "appointment", sourceId: APPT_ID });
  });
  it("accepts a time that IS a currently-offered slot (RPC called)", async () => {
    const res = await moveAppointmentAction(avail({ localTime: "10:00" }));
    expect(res.ok).toBe(true);
    expect(state.rpcCalls).toHaveLength(1);
  });
  it("rejects an arbitrary time not present in the slot list; RPC never called", async () => {
    const res = await moveAppointmentAction(avail({ localTime: "13:37" }));
    expect(res).toEqual({ ok: false, code: "conflict", error: "That time is no longer available. Choose another time." });
    expect(state.rpcCalls).toHaveLength(0);
  });
  it.each([false, undefined, null, true])(
    "classified advisory read failure refuses a member's move before RPC with capacity=%s", async (capacity) => {
      state.studio.practitioner_capacity_enabled = capacity;
      state.practitioner = { id: "pr-1", role: "practitioner" };
      h.getAvailableSlots.mockRejectedValueOnce(new Error("availability_read_failed:defaults:42501"));
      const res = await moveAppointmentAction(avail({ localTime: "03:00" }));
      expect(res).toEqual({ ok: false, error: "We couldn't move the appointment. Please try again." });
      expect(state.rpcCalls).toHaveLength(0);
      expect(h.notify).not.toHaveBeenCalled();
    },
  );
  it("a capacity-ON pre-read cannot authorize fallback after capacity changes during the failed read", async () => {
    state.studio.practitioner_capacity_enabled = true;
    state.practitioner = { id: "pr-1", role: "practitioner" };
    h.getAvailableSlots.mockImplementationOnce(async () => {
      state.studio.practitioner_capacity_enabled = false;
      throw new Error("availability_read_failed:defaults:42501");
    });
    const res = await moveAppointmentAction(avail({ localTime: "03:00" }));
    expect(res).toEqual({ ok: false, error: "We couldn't move the appointment. Please try again." });
    expect(state.rpcCalls).toHaveLength(0);
    expect(h.notify).not.toHaveBeenCalled();
  });
  it("a successful empty advisory read refuses without invoking the command", async () => {
    state.slots = [];
    const res = await moveAppointmentAction(avail({ localTime: "10:00" }));
    expect(res.ok).toBe(false);
    expect(state.rpcCalls).toHaveLength(0);
    expect(h.notify).not.toHaveBeenCalled();
  });
  it.each([new Error("unrelated failure"), "availability_read_failed:defaults:42501"])(
    "does not classify an unrelated error or non-Error rejection as an advisory read failure (%s)", async (failure) => {
      h.getAvailableSlots.mockRejectedValueOnce(failure);
      await expect(moveAppointmentAction(avail({ localTime: "10:00" }))).rejects.toBe(failure);
      expect(state.rpcCalls).toHaveLength(0);
      expect(h.notify).not.toHaveBeenCalled();
    },
  );
  it.each(["blockouts", "defaults", "overrides", "reservations"])(
    "slot discovery returns a sanitized failure, never an empty success, for classified %s read errors", async (stage) => {
      h.getAvailableSlots.mockRejectedValueOnce(new Error(`availability_read_failed:${stage}:PRIVATE_DB_DETAIL`));
      const res = await loadMoveSlotsAction({ appointmentId: APPT_ID, localDate: DAY });
      expect(res).toEqual({ ok: false, error: "Could not load available times." });
      expect(res).not.toHaveProperty("slots");
      expect(state.rpcCalls).toHaveLength(0);
      expect(h.notify).not.toHaveBeenCalled();
    },
  );
  it.each([new Error("unrelated discovery error"), "availability_read_failed:defaults:42501"])(
    "slot discovery does not hide unrelated errors or non-Error rejections (%s)", async (failure) => {
      h.getAvailableSlots.mockRejectedValueOnce(failure);
      await expect(loadMoveSlotsAction({ appointmentId: APPT_ID, localDate: DAY })).rejects.toBe(failure);
      expect(state.rpcCalls).toHaveLength(0);
    },
  );
  it("successful empty slot discovery remains distinct from a read failure", async () => {
    state.slots = [];
    const res = await loadMoveSlotsAction({ appointmentId: APPT_ID, localDate: DAY });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.slots).toEqual([]);
    expect(res).not.toHaveProperty("error");
    expect(state.rpcCalls).toHaveLength(0);
  });
  it("a non-owner can still use available_slot mode", async () => {
    state.practitioner = { id: "prac-2", role: "practitioner" };
    const res = await moveAppointmentAction(avail({ localTime: "14:00" }));
    expect(res.ok).toBe(true);
  });
});
describe("loadMoveSlotsAction — canUseCustomTime is server-derived", () => {
  it("owner → canUseCustomTime true; PHI-free slot list", async () => {
    state.practitioner = { id: "prac-1", role: "owner" };
    const res = await loadMoveSlotsAction({ appointmentId: APPT_ID, localDate: DAY });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.canUseCustomTime).toBe(true);
      expect(res.slots).toEqual([
        { start: localISO("10:00"), end: localISO("11:00"), label: "10:00 AM" },
        { start: localISO("14:00"), end: localISO("15:00"), label: "2:00 PM" },
      ]);
    }
  });
  it("non-owner → canUseCustomTime false", async () => {
    state.practitioner = { id: "prac-2", role: "practitioner" };
    const res = await loadMoveSlotsAction({ appointmentId: APPT_ID, localDate: DAY });
    expect(res.ok && res.canUseCustomTime).toBe(false);
  });
});
