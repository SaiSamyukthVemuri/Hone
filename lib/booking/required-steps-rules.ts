export type BookingConsentTemplate = {
  id: string;
  title: string;
  description: string | null;
  body: string;
  form_type: string;
  version: number;
  templateHash: string;
};

export type BookingStepsInput = {
  intakeSubmitted: boolean;
  templates: BookingConsentTemplate[];
  signatures: Array<{ template_id: string; template_hash: string; response: string }>;
  intakeConsents: Array<{ template_id: string; template_hash: string; response: string }>;
};

export type PendingBookingSteps = {
  intake: boolean;
  consents: BookingConsentTemplate[];
  complete: boolean;
};

// Constraint: card authorization belongs to the card step and photo consent is optional, so neither blocks booking.
const NOT_REQUIRED_TO_BOOK = new Set(["card_authorization", "photo_consent"]);

export function pendingBookingSteps(input: BookingStepsInput): PendingBookingSteps {
  const accepted = (rows: BookingStepsInput["signatures"], t: BookingConsentTemplate) =>
    rows.some((r) => r.template_id === t.id && r.template_hash === t.templateHash && r.response === "accepted");
  const consents = input.templates.filter(
    (t) => !NOT_REQUIRED_TO_BOOK.has(t.form_type) && !accepted(input.signatures, t) && !accepted(input.intakeConsents, t),
  );
  const intake = !input.intakeSubmitted;
  return { intake, consents, complete: !intake && consents.length === 0 };
}
