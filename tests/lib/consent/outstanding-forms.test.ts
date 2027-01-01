import { describe, expect, it } from "vitest";
import { consentFormOutstanding, intakeConsentAcceptances } from "@/lib/consent/outstanding-forms";
import { pendingBookingSteps } from "@/lib/booking/required-steps-rules";

const treatment = { id: "t-treat", title: "Treatment", description: null, body: "Body", form_type: "treatment_consent", version: 2, templateHash: "hash-v2" };
const photo = { ...treatment, id: "t-photo", form_type: "photo_consent", templateHash: "photo-v2" };
const card = { ...treatment, id: "t-card", form_type: "card_authorization", templateHash: "card-v2" };

const intakeResponses = {
  intake_consent_responses: {
    forms: [{ template_id: "t-treat", template_hash: "hash-v2", response: "accepted" }],
  },
};

// The old portal rule: a treatment consent counted only when a signature row existed at the current version.
function oldPortalSaysDue(sigs: Array<{ template_id: string; template_version: number }>) {
  return !sigs.some((s) => s.template_id === treatment.id && s.template_version === treatment.version);
}

describe("canonical outstanding-forms rule", () => {
  it("reproduces the mismatch: booking accepts an intake consent the old portal still listed as due", () => {
    const intakeConsents = intakeConsentAcceptances(intakeResponses);
    const steps = pendingBookingSteps({ intakeSubmitted: true, templates: [treatment], signatures: [], intakeConsents });
    expect(steps.complete).toBe(true);
    expect(oldPortalSaysDue([])).toBe(true);
    expect(consentFormOutstanding(treatment, { signatures: [], intakeConsents })).toBe(false);
  });

  it("asks again for a form signed only at an older version, as booking does", () => {
    const old = [{ template_id: "t-treat", template_hash: "hash-v1", template_version: 1, response: "accepted" }];
    const steps = pendingBookingSteps({ intakeSubmitted: true, templates: [treatment], signatures: old, intakeConsents: [] });
    expect(steps.consents.map((c) => c.id)).toEqual(["t-treat"]);
    expect(consentFormOutstanding(treatment, { signatures: old, intakeConsents: [] })).toBe(true);
  });

  it("treats any earlier photo consent answer as done, since photo consent is optional", () => {
    const denied = [{ template_id: "t-photo", template_hash: "photo-v1", template_version: 1, response: "denied" }];
    expect(consentFormOutstanding(photo, { signatures: denied, intakeConsents: [] })).toBe(false);
    expect(consentFormOutstanding(photo, { signatures: [], intakeConsents: [] })).toBe(true);
  });

  it("keeps card authorization on its version rule", () => {
    const sig = [{ template_id: "t-card", template_hash: "other", template_version: 2, response: "accepted" }];
    expect(consentFormOutstanding(card, { signatures: sig, intakeConsents: [] })).toBe(false);
    expect(consentFormOutstanding(card, { signatures: [{ ...sig[0], template_version: 1 }], intakeConsents: [] })).toBe(true);
  });

  it("ignores malformed intake consent records", () => {
    expect(intakeConsentAcceptances(null)).toEqual([]);
    expect(intakeConsentAcceptances({ intake_consent_responses: { forms: [{ template_id: 1 }] } })).toEqual([]);
  });
});
