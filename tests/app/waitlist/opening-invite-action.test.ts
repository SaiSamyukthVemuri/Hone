import { beforeEach, describe, expect, it, vi } from "vitest";
const session = vi.fn();
const freedTime = vi.fn();
const starts = vi.fn();
const invite = vi.fn();
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: () => session() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/waitlist/cancellation-opening-read", () => ({ readFreedTime: (...a: unknown[]) => freedTime(...a), readConsultationStarts: (...a: unknown[]) => starts(...a) }));
vi.mock("@/app/(app)/settings/waitlist/invite-actions", () => ({ inviteToBookAction: (...a: unknown[]) => invite(...a) }));
import { inviteForOpeningAction } from "@/app/(app)/waitlist/opening/[appointmentId]/actions";
import { invitationNoticeFor, OPENING_TAKEN_COPY } from "@/lib/waitlist/invite-to-book-contract";

const APPT = "33333333-3333-4333-8333-333333333333";
const SERVICE = "22222222-2222-4222-8222-222222222222";
const form = (service = SERVICE) => {
  const f = new FormData();
  f.set("entry_id", "11111111-1111-4111-8111-111111111111");
  f.set("service_id", service);
  f.set("allowed_days_preset", "every");
  f.set("window_days", "7");
  return f;
};
const COMMITTED = { outcome: { state: "committed", expiresAt: "2027-01-03T00:00:00Z", delivery: "accepted" } };
beforeEach(() => {
  for (const m of [session, freedTime, starts, invite, revalidatePath]) m.mockReset();
  session.mockResolvedValue({ studio: { id: "s", slug: "a", timezone: "UTC" }, practitioner: { role: "owner", user_id: "u" } });
  freedTime.mockResolvedValue({ kind: "ok", freed: { appointmentId: APPT } });
  starts.mockResolvedValue({ ok: true, starts: [{ start: "x", end: "y" }], beyondRange: false });
  invite.mockResolvedValue(COMMITTED);
});

describe("inviting for a freed time", () => {
  it("sends through the existing invitation action, unchanged, and refreshes this page", async () => {
    const f = form();
    expect(await inviteForOpeningAction(APPT, f)).toEqual(COMMITTED);
    expect(invite).toHaveBeenCalledTimes(1);
    expect(invite.mock.calls[0]?.[0]).toBe(f);
    expect(starts.mock.calls[0]?.[2]).toBe(SERVICE);
    expect(revalidatePath).toHaveBeenCalledWith(`/waitlist/opening/${APPT}`);
  });
  it.each([
    ["the appointment is no longer cancelled", () => freedTime.mockResolvedValue({ kind: "none" })],
    ["someone booked the time first", () => starts.mockResolvedValue({ ok: true, starts: [], beyondRange: false })],
  ])("sends nothing when %s", async (_, arrange) => {
    arrange();
    expect(await inviteForOpeningAction(APPT, form())).toEqual({ outcome: null, reason: "opening_taken" });
    expect(invite).not.toHaveBeenCalled();
  });
  it.each([
    ["appointment", () => freedTime.mockResolvedValue({ kind: "unavailable" })],
    ["calendar", () => starts.mockResolvedValue({ ok: false })],
  ])("sends nothing when the %s cannot be read, and does not call it taken", async (_, arrange) => {
    arrange();
    expect(await inviteForOpeningAction(APPT, form())).toEqual({ outcome: { state: "refused", code: "estimate_unreadable" } });
    expect(invite).not.toHaveBeenCalled();
  });
  it("refuses a team member before any read", async () => {
    session.mockResolvedValue({ studio: { id: "s" }, practitioner: { role: "practitioner", user_id: "u" } });
    expect(await inviteForOpeningAction(APPT, form())).toEqual({ outcome: { state: "refused", code: "not_owner" } });
    expect(freedTime).not.toHaveBeenCalled();
    expect(invite).not.toHaveBeenCalled();
  });
  it("refuses a form without a consultation", async () => {
    expect(await inviteForOpeningAction(APPT, form(""))).toEqual({ outcome: null, reason: "malformed_submission" });
    expect(invite).not.toHaveBeenCalled();
  });
  it("tells the owner that nothing was created", () => {
    expect(invitationNoticeFor(null, "opening_taken")).toEqual({ tone: "error", message: OPENING_TAKEN_COPY, invitationExists: false });
  });
});
