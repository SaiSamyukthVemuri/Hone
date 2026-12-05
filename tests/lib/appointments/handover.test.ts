import { describe, expect, it } from "vitest";
import { canCompleteAppointment } from "@/lib/appointments/completion-authority";
import {
  canHandOverAppointment,
  handoverOutcome,
  isMissingCommand,
  readyForCheckoutOutcome,
} from "@/lib/appointments/handover";

// HON-48 / HON-44 (Sam, 5 Dec). The app-side rules mirror 0415; the database is the authority.

describe("canCompleteAppointment (absorbs #1315's helper)", () => {
  const owner = { id: "o", role: "owner" };
  const pat = { id: "p", role: "practitioner" };
  it("the owner completes any appointment, assigned or not", () => {
    expect(canCompleteAppointment(owner, "p")).toBe(true);
    expect(canCompleteAppointment(owner, null)).toBe(true);
  });
  it("a practitioner completes only an appointment assigned to them (a covering practitioner after a handover)", () => {
    expect(canCompleteAppointment(pat, "p")).toBe(true);
    expect(canCompleteAppointment(pat, "q")).toBe(false);
  });
  // PINNED, pending Sam's decision: flip together with the 0415 clause.
  it("pinned: a practitioner cannot complete an unassigned or owner-assigned appointment", () => {
    expect(canCompleteAppointment(pat, null)).toBe(false);
    expect(canCompleteAppointment(pat, undefined)).toBe(false);
    expect(canCompleteAppointment(pat, "o")).toBe(false);
  });
  it("any other role has no path", () => {
    expect(canCompleteAppointment({ id: "p", role: "receptionist" }, "p")).toBe(false);
    expect(canCompleteAppointment({ id: "p", role: null }, "p")).toBe(false);
  });
});

describe("canHandOverAppointment", () => {
  it("the assignee or an owner, on a confirmed appointment only", () => {
    expect(canHandOverAppointment({ id: "p", role: "practitioner" }, { practitionerId: "p", status: "confirmed" })).toBe(true);
    expect(canHandOverAppointment({ id: "o", role: "owner" }, { practitionerId: "p", status: "confirmed" })).toBe(true);
    expect(canHandOverAppointment({ id: "q", role: "practitioner" }, { practitionerId: "p", status: "confirmed" })).toBe(false);
    expect(canHandOverAppointment({ id: "p", role: "practitioner" }, { practitionerId: "p", status: "completed" })).toBe(false);
  });
});

describe("handoverOutcome: every result the command returns has plain copy, and success is only success", () => {
  it("handed_over and a retried already_handed_over are success", () => {
    expect(handoverOutcome("handed_over")).toEqual({ ok: true, message: "Appointment handed over." });
    expect(handoverOutcome("already_handed_over")).toEqual({ ok: true, message: "Appointment handed over." });
  });
  it.each([
    ["not_authorized", "Only the assigned practitioner or the studio owner can hand over this appointment."],
    ["appointment_not_found", "Appointment not found."],
    ["appointment_not_open", "Only a confirmed appointment can be handed over."],
    ["stale_appointment", "This appointment changed in another window. Refresh and try again."],
    ["request_key_reused", "This appointment changed in another window. Refresh and try again."],
    ["same_practitioner", "Choose a different practitioner."],
    ["invalid_practitioner", "That practitioner isn't available for this appointment."],
    ["not_eligible", "That practitioner doesn't offer this service."],
    ["booking_paused", "Booking is paused for this studio."],
    ["practitioner_closed", "That practitioner isn't working at this time."],
    ["outside_availability", "That practitioner isn't working at this time."],
    ["buffer_conflict", "That practitioner is busy at this time."],
    ["something_new", "We couldn't hand over this appointment. Please try again."],
    [undefined, "We couldn't hand over this appointment. Please try again."],
  ])("%s", (result, error) => {
    expect(handoverOutcome(result as string | undefined)).toEqual({ ok: false, error });
  });
});

describe("readyForCheckoutOutcome", () => {
  it("marked and already_marked are success", () => {
    expect(readyForCheckoutOutcome("marked")).toEqual({ ok: true, message: "Marked ready for checkout." });
    expect(readyForCheckoutOutcome("already_marked")).toEqual({ ok: true, message: "Marked ready for checkout." });
  });
  it("refusals", () => {
    expect(readyForCheckoutOutcome("not_completed")).toEqual({ ok: false, error: "Mark the visit completed first." });
    expect(readyForCheckoutOutcome("not_authorized")).toEqual({
      ok: false,
      error: "Only the assigned practitioner or the studio owner can mark this visit ready for checkout.",
    });
    expect(readyForCheckoutOutcome("x")).toEqual({ ok: false, error: "We couldn't mark this visit ready for checkout. Please try again." });
  });
});

describe("isMissingCommand: the app may deploy before 0415 is applied", () => {
  it("recognises PostgREST's missing-function code and Postgres's undefined_function", () => {
    expect(isMissingCommand({ code: "PGRST202" })).toBe(true);
    expect(isMissingCommand({ code: "42883" })).toBe(true);
    expect(isMissingCommand({ code: "42P01" })).toBe(true);
    expect(isMissingCommand({ code: "23P01" })).toBe(false);
    expect(isMissingCommand(null)).toBe(false);
  });
});
