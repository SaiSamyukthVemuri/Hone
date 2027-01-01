import type { BookingConsentTemplate, PendingBookingSteps } from "@/lib/booking/required-steps-rules";

export const FORMS_CHANGED = "Your forms changed while you were signing. Please review them again.";
export const INTAKE_SAVED_SIGN_FAILED =
  "Your intake is saved, but we couldn't record your signature, so your visit isn't booked yet. Please sign again.";
const STEPS_UNREADABLE = "We couldn't load your forms. Please try again.";
const INTAKE_NOT_READY = "Please finish your intake questions first.";
export const CARD_NOT_READY = "Please add your card before confirming your visit.";

type Outcome = { ok: true } | { ok: false; error: string };

export type FinishBookingDeps<B> = {
  loadSteps: () => Promise<{ ok: true; steps: PendingBookingSteps } | { ok: false }>;
  submitIntake: () => Promise<Outcome>;
  sign: (owed: BookingConsentTemplate[]) => Promise<Outcome>;
  book: () => Promise<B>;
};

export type FinishBookingFailure = { ok: false; error: string; intakeSaved?: boolean };

export async function finishBooking<B extends { ok: boolean }>(
  input: { offered: ReadonlyMap<string, string>; intakeReady: boolean },
  deps: FinishBookingDeps<B>,
): Promise<B | (B & { intakeSaved: boolean }) | FinishBookingFailure> {
  let steps = await deps.loadSteps();
  if (!steps.ok) return { ok: false, error: STEPS_UNREADABLE };

  let intakeSaved = input.intakeReady && !steps.steps.intake;
  if (steps.steps.intake) {
    if (!input.intakeReady) return { ok: false, error: INTAKE_NOT_READY, intakeSaved: false };
    const submitted = await deps.submitIntake();
    if (!submitted.ok) return { ok: false, error: submitted.error, intakeSaved: false };
    intakeSaved = true;
    steps = await deps.loadSteps();
    if (!steps.ok) return { ok: false, error: INTAKE_SAVED_SIGN_FAILED, intakeSaved };
    if (steps.steps.intake) return { ok: false, error: INTAKE_SAVED_SIGN_FAILED, intakeSaved };
  }

  const owed = steps.steps.consents;
  if (owed.some((t) => input.offered.get(t.id) !== t.templateHash)) {
    return { ok: false, error: FORMS_CHANGED, intakeSaved };
  }
  if (owed.length > 0) {
    const signed = await deps.sign(owed);
    if (!signed.ok) return { ok: false, error: intakeSaved ? INTAKE_SAVED_SIGN_FAILED : signed.error, intakeSaved };
  }
  if (steps.steps.card) return { ok: false, error: CARD_NOT_READY, intakeSaved };
  const booked = await deps.book();
  return booked.ok || !intakeSaved ? booked : { ...booked, intakeSaved };
}
