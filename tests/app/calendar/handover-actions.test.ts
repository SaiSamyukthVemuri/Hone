import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-48 / HON-44: the handover and Ready for checkout server actions, run for real with the RLS client
// stubbed. The actor is never sent: the command resolves it from auth.uid(), so the action passes only the
// appointment, the target, the expected current practitioner and the request key.

const state: {
  practitioner: { id: string; role: string; active: boolean };
  rpc: { data: unknown; error: { code?: string; message?: string } | null };
  calls: Array<{ name: string; args: Record<string, unknown> }>;
  revalidated: string[];
} = {
  practitioner: { id: "p1", role: "practitioner", active: true },
  rpc: { data: null, error: null },
  calls: [],
  revalidated: [],
};

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: state.practitioner, studio: { id: "studio-1" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      state.calls.push({ name, args });
      return state.rpc;
    },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => state.revalidated.push(p) }));

import { handOverAppointmentAction, markReadyForCheckoutAction } from "@/app/(app)/calendar/handover-actions";

const APPT = "11111111-1111-4111-8111-111111111111";
const TARGET = "22222222-2222-4222-8222-222222222222";
const CURRENT = "33333333-3333-4333-8333-333333333333";
const KEY = "44444444-4444-4444-8444-444444444444";

function handoverForm(over: Record<string, string> = {}): FormData {
  const f = new FormData();
  const v = { appointment_id: APPT, target_practitioner_id: TARGET, expected_practitioner_id: CURRENT, request_key: KEY, ...over };
  for (const [k, val] of Object.entries(v)) f.set(k, val);
  return f;
}

beforeEach(() => {
  state.practitioner = { id: "p1", role: "practitioner", active: true };
  state.rpc = { data: null, error: null };
  state.calls = [];
  state.revalidated = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("handOverAppointmentAction", () => {
  it("calls the command with the form's ids and the request key, never an actor, and revalidates on success", async () => {
    state.rpc = { data: [{ result: "handed_over", handover_id: "h1" }], error: null };
    const forged = handoverForm({ actor_practitioner_id: "forged", studio_id: "other-studio" });
    expect(await handOverAppointmentAction(forged)).toEqual({ ok: true, message: "Appointment handed over." });
    expect(state.calls).toEqual([
      {
        name: "hand_over_appointment",
        args: {
          p_appointment_id: APPT,
          p_studio_id: "studio-1",
          p_target_practitioner_id: TARGET,
          p_expected_practitioner_id: CURRENT,
          p_request_key: KEY,
        },
      },
    ]);
    expect(state.revalidated).toEqual(expect.arrayContaining([`/calendar/${APPT}`, "/dashboard", "/notifications"]));
  });

  it("an unassigned appointment is sent with a null expected practitioner", async () => {
    state.rpc = { data: [{ result: "handed_over", handover_id: "h1" }], error: null };
    await handOverAppointmentAction(handoverForm({ expected_practitioner_id: "" }));
    expect(state.calls[0].args.p_expected_practitioner_id).toBeNull();
  });

  it("maps a refusal to its copy and revalidates nothing", async () => {
    state.rpc = { data: [{ result: "not_authorized", handover_id: null }], error: null };
    expect(await handOverAppointmentAction(handoverForm())).toEqual({
      ok: false,
      error: "Only the assigned practitioner or the studio owner can hand over this appointment.",
    });
    expect(state.revalidated).toEqual([]);
  });

  it("an exclusion violation (the target is booked) is a conflict, not raw database text", async () => {
    state.rpc = { data: null, error: { code: "23P01", message: 'conflicting key value violates exclusion constraint "x"' } };
    expect(await handOverAppointmentAction(handoverForm())).toEqual({ ok: false, error: "That practitioner is busy at this time." });
  });

  it("before 0415 is applied, says the feature is not available yet", async () => {
    state.rpc = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
    expect(await handOverAppointmentAction(handoverForm())).toEqual({ ok: false, error: "Handover isn't available yet." });
  });

  it("refuses malformed ids and an inactive caller without calling the command", async () => {
    expect((await handOverAppointmentAction(handoverForm({ request_key: "nope" }))).ok).toBe(false);
    expect((await handOverAppointmentAction(handoverForm({ target_practitioner_id: "" }))).ok).toBe(false);
    state.practitioner = { id: "p1", role: "practitioner", active: false };
    expect((await handOverAppointmentAction(handoverForm())).ok).toBe(false);
    expect(state.calls).toEqual([]);
  });
});

describe("markReadyForCheckoutAction", () => {
  it("calls the command with only the appointment and studio, and revalidates on success", async () => {
    state.rpc = { data: "marked", error: null };
    const f = new FormData();
    f.set("appointment_id", APPT);
    expect(await markReadyForCheckoutAction(f)).toEqual({ ok: true, message: "Marked ready for checkout." });
    expect(state.calls).toEqual([
      { name: "mark_appointment_ready_for_checkout", args: { p_appointment_id: APPT, p_studio_id: "studio-1" } },
    ]);
    expect(state.revalidated).toEqual(expect.arrayContaining([`/calendar/${APPT}`, "/dashboard"]));
  });

  it("maps refusals and the missing command", async () => {
    const f = new FormData();
    f.set("appointment_id", APPT);
    state.rpc = { data: "not_completed", error: null };
    expect(await markReadyForCheckoutAction(f)).toEqual({ ok: false, error: "Mark the visit completed first." });
    state.rpc = { data: null, error: { code: "PGRST202" } };
    expect(await markReadyForCheckoutAction(f)).toEqual({ ok: false, error: "Ready for checkout isn't available yet." });
  });
});
