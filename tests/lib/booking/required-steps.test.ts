import { describe, expect, it } from "vitest";
import { pendingBookingSteps, type BookingConsentTemplate } from "@/lib/booking/required-steps-rules";

const t = (id: string, form_type: string, hash = `h-${id}`): BookingConsentTemplate => ({
  id, title: id, description: null, body: "body", form_type, version: 1, templateHash: hash,
});

describe("pendingBookingSteps", () => {
  it("asks for an intake until one is submitted, then for each unsigned required consent", () => {
    const templates = [t("treat", "treatment_consent"), t("general", "general")];
    const before = pendingBookingSteps({ intakeSubmitted: false, templates, signatures: [], intakeConsents: [] });
    expect(before.intake).toBe(true);
    expect(before.consents.map((c) => c.id)).toEqual(["treat", "general"]);
    expect(before.complete).toBe(false);
  });

  it("is complete only when the intake is submitted and every required consent is currently accepted", () => {
    const templates = [t("treat", "treatment_consent"), t("general", "general")];
    const steps = pendingBookingSteps({
      intakeSubmitted: true,
      templates,
      signatures: [{ template_id: "general", template_hash: "h-general", response: "accepted" }],
      intakeConsents: [{ template_id: "treat", template_hash: "h-treat", response: "accepted" }],
    });
    expect(steps).toEqual({ intake: false, consents: [], card: false, complete: true });
  });

  it("asks again when the signature was for an older version of the form", () => {
    const steps = pendingBookingSteps({
      intakeSubmitted: true,
      templates: [t("general", "general", "h-v2")],
      signatures: [{ template_id: "general", template_hash: "h-v1", response: "accepted" }],
      intakeConsents: [],
    });
    expect(steps.consents.map((c) => c.id)).toEqual(["general"]);
    expect(steps.complete).toBe(false);
  });

  it("never holds a booking back for a declined answer recorded as accepted elsewhere, or for card and photo forms", () => {
    const steps = pendingBookingSteps({
      intakeSubmitted: true,
      templates: [t("card", "card_authorization"), t("photo", "photo_consent"), t("treat", "treatment_consent")],
      signatures: [{ template_id: "treat", template_hash: "h-treat", response: "denied" }],
      intakeConsents: [],
    });
    expect(steps.consents.map((c) => c.id)).toEqual(["treat"]);
  });

  it("follows the studio's intake policy and each form's booking requirement", () => {
    const templates = [
      { ...t("later", "general"), booking_requirement: "after_booking" as const },
      { ...t("skip", "general"), booking_requirement: "not_requested" as const },
      { ...t("now", "general"), booking_requirement: "before_booking" as const },
      { ...t("card", "card_authorization"), booking_requirement: "before_booking" as const },
    ];
    for (const intakePolicy of ["after_booking", "not_requested"] as const) {
      const steps = pendingBookingSteps({ intakeSubmitted: false, intakePolicy, templates, signatures: [], intakeConsents: [] });
      expect(steps.intake).toBe(false);
      expect(steps.consents.map((c) => c.id)).toEqual(["now"]);
    }
  });

  it("is not complete while the studio's card requirement is unmet", () => {
    const steps = pendingBookingSteps({ intakeSubmitted: true, templates: [], signatures: [], intakeConsents: [], cardPending: true });
    expect(steps).toEqual({ intake: false, consents: [], card: true, complete: false });
  });
});
