export type ConsentBookingRequirement = "before_booking" | "after_booking" | "not_requested";

export type BookingConsentTemplate = {
  id: string;
  title: string;
  description: string | null;
  body: string;
  form_type: string;
  version: number;
  templateHash: string;
  booking_requirement?: ConsentBookingRequirement | null;
};

export type ConsentAcceptance = { template_id: string; template_hash: string; response: string };

export type BookingStepsInput = {
  intakeSubmitted: boolean;
  intakePolicy?: "before_confirmation" | "after_booking" | "not_requested";
  templates: BookingConsentTemplate[];
  signatures: ConsentAcceptance[];
  intakeConsents: ConsentAcceptance[];
  cardPending?: boolean;
};

export type PendingBookingSteps = {
  intake: boolean;
  consents: BookingConsentTemplate[];
  card: boolean;
  complete: boolean;
};

// Constraint: card authorization belongs to the card step and photo consent is optional, so neither blocks booking.
const NEVER_REQUIRED_TO_BOOK = new Set(["card_authorization", "photo_consent"]);

export function effectiveBookingRequirement(
  t: Pick<BookingConsentTemplate, "form_type" | "booking_requirement">,
): ConsentBookingRequirement {
  if (NEVER_REQUIRED_TO_BOOK.has(t.form_type)) {
    return t.booking_requirement === "not_requested" ? "not_requested" : "after_booking";
  }
  return t.booking_requirement ?? "before_booking";
}

// Constraint: one acceptance rule for booking, confirmation and the portal checklist.
export function consentAcceptedAtCurrentText(
  t: Pick<BookingConsentTemplate, "id" | "templateHash">,
  acceptances: { signatures: readonly ConsentAcceptance[]; intakeConsents: readonly ConsentAcceptance[] },
): boolean {
  const accepted = (rows: readonly ConsentAcceptance[]) =>
    rows.some((r) => r.template_id === t.id && r.template_hash === t.templateHash && r.response === "accepted");
  return accepted(acceptances.signatures) || accepted(acceptances.intakeConsents);
}

export function pendingBookingSteps(input: BookingStepsInput): PendingBookingSteps {
  const consents = input.templates.filter(
    (t) => effectiveBookingRequirement(t) === "before_booking" && !consentAcceptedAtCurrentText(t, input),
  );
  const intakeDue = (input.intakePolicy ?? "before_confirmation") === "before_confirmation";
  const intake = intakeDue && !input.intakeSubmitted;
  const card = input.cardPending === true;
  return { intake, consents, card, complete: !intake && consents.length === 0 && !card };
}
