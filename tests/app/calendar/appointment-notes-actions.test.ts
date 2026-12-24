import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadLatestAppointmentNotesAction, setAppointmentNotesAction } from "@/app/(app)/calendar/appointment-repair-actions";

const mocks = vi.hoisted(() => ({
  identity: vi.fn(), revalidate: vi.fn(), admin: vi.fn(), rpc: vi.fn(),
  signedIn: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), single: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: mocks.identity }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.signedIn }));
vi.mock("@/lib/billing/visit-payments", () => ({ visitHasSplitMoney: vi.fn() }));

const appointmentId = "c0d8c6b8-da6a-4a05-a756-6f138d8c1336";
const studioId = "01d665de-656f-4ba2-ac01-4fe08ffc23ef";
const userId = "1c046a76-b721-4bfc-a0e3-1ed98fe5ad46";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.identity.mockResolvedValue({ studio: { id: studioId }, practitioner: { user_id: userId } });
  mocks.admin.mockReturnValue({ rpc: mocks.rpc });
  mocks.signedIn.mockResolvedValue({ from: mocks.from });
  mocks.from.mockReturnValue({ select: mocks.select });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ eq: mocks.eq, maybeSingle: mocks.single });
});

describe("appointment notes CAS action", () => {
  it("rejects a missing expectation rather than treating it as an empty note", async () => {
    // Runtime requests must provide the field even if they don't run the app's TypeScript.
    const omitted = { appointmentId, notes: "Draft" } as Parameters<typeof setAppointmentNotesAction>[0];
    expect(await setAppointmentNotesAction(omitted)).toMatchObject({ ok: false });
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("forwards null exactly, derives the command scope, and returns a typed conflict without revalidation", async () => {
    mocks.rpc.mockResolvedValue({ data: "notes_changed", error: null });
    expect(await setAppointmentNotesAction({ appointmentId, notes: "Draft", expectedNotes: null }))
      .toMatchObject({ ok: false, code: "notes_changed" });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("set_appointment_notes_if_current", {
      p_appointment_id: appointmentId, p_studio_id: studioId, p_actor_user_id: userId,
      p_notes: "Draft", p_expected_notes: null,
    });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });
});

describe("the latest saved notes action", () => {
  it("reads only notes in the signed-in practitioner's studio, preserving null", async () => {
    mocks.single.mockResolvedValue({ data: { notes: null }, error: null });
    expect(await loadLatestAppointmentNotesAction(appointmentId)).toEqual({ ok: true, notes: null });
    expect(mocks.admin).not.toHaveBeenCalled();
    expect(mocks.from).toHaveBeenCalledExactlyOnceWith("appointments");
    expect(mocks.select).toHaveBeenCalledExactlyOnceWith("notes");
    expect(mocks.eq.mock.calls).toEqual([["id", appointmentId], ["studio_id", studioId]]);
  });

  it("refuses an inactive or studio-switched identity before opening a client", async () => {
    mocks.identity.mockRejectedValue(new Error("No active practitioner in this studio"));
    expect(await loadLatestAppointmentNotesAction(appointmentId)).toMatchObject({ ok: false });
    expect(mocks.signedIn).not.toHaveBeenCalled();
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("returns the same failure for an absent row or refused read", async () => {
    mocks.single.mockResolvedValueOnce({ data: null, error: null });
    mocks.single.mockResolvedValueOnce({ data: null, error: { code: "42501" } });
    const absent = await loadLatestAppointmentNotesAction(appointmentId);
    expect(absent).toMatchObject({ ok: false });
    expect(await loadLatestAppointmentNotesAction(appointmentId)).toEqual(absent);
  });
});
