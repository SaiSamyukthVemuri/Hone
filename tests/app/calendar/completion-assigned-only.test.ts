import { beforeEach, describe, expect, it, vi } from "vitest";

// Decision 3 (1 Nov) with HON-48's covering rule (5 Dec): a practitioner completes only an appointment
// assigned to them (a covering practitioner after a handover); the owner any. markAppointmentCompleteAction
// checks the assignment through the caller's RLS client before calling the command; 0415 enforces the same
// rule in the database, and its refusal maps to the same sentence.

const NOT_ALLOWED = "Only the practitioner assigned to this appointment, or the studio owner, can mark it complete.";

const state: {
  practitioner: { id: string; role: string; active: boolean };
  assignment: { practitioner_id: string | null } | null;
  rpcError: { message: string; code?: string } | null;
  rpcCalls: Array<Record<string, unknown>>;
  reads: string[];
  readFails: boolean;
} = { practitioner: { id: "p1", role: "practitioner", active: true }, assignment: null, rpcError: null, rpcCalls: [], reads: [], readFails: false };

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: state.practitioner, studio: { id: "studio-1", timezone: "UTC" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      state.reads.push(table);
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () =>
          state.readFails ? { data: null, error: { code: "08006", message: "connection failure" } } : { data: state.assignment, error: null },
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (_name: string, args: Record<string, unknown>) => {
      state.rpcCalls.push(args);
      return { error: state.rpcError };
    },
  }),
}));
vi.mock("@/app/(app)/calendar/postcare-auto-send", () => ({ autoSendPostcareOnComplete: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { markAppointmentCompleteAction } from "@/app/(app)/calendar/actions";

function fd(extra: Record<string, string> = {}): FormData {
  const f = new FormData();
  f.set("appointment_id", "11111111-1111-1111-1111-111111111111");
  for (const [k, v] of Object.entries(extra)) f.set(k, v);
  return f;
}

beforeEach(() => {
  state.practitioner = { id: "p1", role: "practitioner", active: true };
  state.assignment = null;
  state.rpcError = null;
  state.rpcCalls = [];
  state.reads = [];
  state.readFails = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("markAppointmentCompleteAction: assigned practitioner or owner", () => {
  it("the assigned (or covering) practitioner completes; the command receives the SESSION's id", async () => {
    state.assignment = { practitioner_id: "p1" };
    expect(await markAppointmentCompleteAction(fd({ practitioner_id: "forged", actor_id: "forged" }))).toEqual({ ok: true });
    expect(state.rpcCalls).toEqual([{ p_appointment_id: "11111111-1111-1111-1111-111111111111", p_studio_id: "studio-1", p_practitioner_id: "p1" }]);
    expect(state.reads).toEqual(["appointments"]);
  });

  it.each([
    ["someone else's", { practitioner_id: "p2" }],
    ["unassigned (pinned, pending Sam)", { practitioner_id: null }],
    ["not found or another studio's", null],
  ])("%s appointment is refused with one sentence and the command is never called", async (_l, assignment) => {
    state.assignment = assignment;
    expect(await markAppointmentCompleteAction(fd())).toEqual({ ok: false, error: NOT_ALLOWED });
    expect(state.rpcCalls).toEqual([]);
  });

  it("a failed assignment read says completion could not be checked (not that it isn't theirs) and calls no command", async () => {
    state.readFails = true;
    const r = await markAppointmentCompleteAction(fd());
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/^Could not check this appointment/) });
    expect(state.rpcCalls).toEqual([]);
  });

  it("the owner completes without the assignment read", async () => {
    state.practitioner = { id: "o1", role: "owner", active: true };
    expect(await markAppointmentCompleteAction(fd())).toEqual({ ok: true });
    expect(state.reads).toEqual([]);
    expect(state.rpcCalls).toHaveLength(1);
  });

  it("the database refusal (a handover raced the click) maps to the same sentence", async () => {
    state.assignment = { practitioner_id: "p1" };
    state.rpcError = { message: "only the assigned practitioner or an owner can complete this appointment", code: "42501" };
    expect(await markAppointmentCompleteAction(fd())).toEqual({ ok: false, error: NOT_ALLOWED });
  });
});
