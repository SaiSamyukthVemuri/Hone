import { invitationExpiryLabel } from "./invitation-deadline";
import { localDateString, localDayOfWeek, formatLocalDateLabel } from "@/lib/booking/tz";
import {
  evaluateInvitationScope,
  type InvitationScope,
} from "@/lib/booking/waitlist-invitation-scope";
import type {
  BeginProofOutcome,
  CompleteProofOutcome,
  DeclineOutcome,
  RedeemOutcome,
  ResolveOutcome,
} from "@/lib/booking/waitlist-invitation";

export type OfferedSlot = {
  start: string;
  end: string;
  startLabel: string;
};

export type NonEmptySlots = readonly [OfferedSlot, ...OfferedSlot[]];

export type OfferedDay = {
  date: string;
  dateLabel: string;
  slots: NonEmptySlots;
};

export type OfferPresentation = {
  studioName: string;
  serviceName: string;
  serviceDurationMinutes: number;
  studioTimezone: string;
};

export type RecoverableProofFailure =
  | "wrong_challenge"
  | "no_challenge"
  | "challenge_expired"
  | "too_many_attempts"
  | "recipient_changed"
  | "invalid_input";

export type ProofStage =
  | { kind: "required" }
  | { kind: "requesting" }
  | { kind: "sent"; maskedContact: string; expiresAt: string }
  /**
   * A submitted code is being checked. Carries the same context as `sent` so
   * the screen can keep showing WHAT was submitted and to which address --
   * blanking the field mid-verification loses the recipient's place.
   */
  | { kind: "verifying"; maskedContact: string; expiresAt: string; submittedCode: string }
  | {
      kind: "failed";
      reason: RecoverableProofFailure;
      maskedContact: string;
      expiresAt: string;
    }
  | { kind: "unavailable"; retryable: boolean }
  | { kind: "proven" };

export type UnprovenProofStage = Exclude<ProofStage, { kind: "proven" }>;

export type BookingRefusal =
  | "slot_taken"
  /** The offer does not cover that request -- wrong service, day or date. */
  | "not_permitted"
  /** In doubt: the attempt may or may not have reached the studio. */
  | "unavailable"
  /** 0319: the optional text was refused. Nothing changed; the offer is intact. */
  | "note_invalid"
  /** The phone number sent with a "none of these times work" answer was refused (a class only: nothing typed is echoed). Nothing changed. */
  | "contact_invalid"
  /** 0319: the "these times don't work" tap did not complete. Nothing changed. */
  | "feedback_unavailable";

export type ProofNotice =
  | "proof_lapsed"
  /** In doubt: the decline may or may not have reached the studio. */
  | "decline_unavailable"
  /**
   * Proof succeeded but this server could not keep it, so the recipient has to
   * start the exchange again. Distinct from `decline_unavailable` because it is
   * not about declining, and distinct from the `unavailable` STAGE because that
   * one says "we couldn't send your code" -- here the code arrived and worked.
   */
  | "proof_not_retained";

export type InvitationClosedReason =
  | "expired"
  | "revoked"
  | "already_redeemed"
  /**
   * The invitation is spent and the holder has NOT proven they are its
   * recipient in this browser. Says only that it was used: no service, time,
   * studio detail or booking outcome (a link alone must not disclose them).
   */
  | "already_used"
  /**
   * The invitation is spent, the holder is proven, and the database cannot
   * confirm a live booking behind it. Says nothing about an appointment.
   */
  | "used_contact_studio"
  /**
   * The redeem committed and the appointment did not.
   *
   * DISTINCT FROM `already_redeemed`, which is not a near-synonym here. That one
   * means an appointment EXISTS and a confirmation was sent, so its copy tells
   * the recipient to check their email. In this case no appointment was created
   * and no confirmation will ever arrive -- reusing it asserted a booking that
   * does not exist and sent the recipient looking for mail that never comes.
   */
  | "consumed_without_booking"
  /**
   * The invitation was spent and THIS SERVER CANNOT SAY whether the booking
   * committed.
   *
   * DISTINCT FROM `consumed_without_booking`, and the distinction is the whole
   * point. That reason asserts no appointment exists — it tells the recipient
   * nothing is booked and the studio can book the time. Both statements are
   * unsafe here.
   *
   * Migration 0195 writes the appointment, its audit row and the conversion in
   * ONE transaction. When the RPC response is lost, the transaction may well
   * have COMMITTED: the appointment can already exist. Treating a transport
   * failure as "nothing happened" invites a second booking for a person who may
   * already hold one.
   *
   * So this reason claims neither outcome. It says the state is unknown and the
   * studio must CHECK before acting.
   */
  | "booking_outcome_unknown"
  /**
   * The offer names a service the public booking path cannot accept from a new
   * client -- not a consultation, or no longer active.
   *
   * ITS OWN REASON, not folded into `revoked`. Nobody withdrew this offer: it
   * is still live, and the studio can still see it as live. Saying "the studio
   * has withdrawn this" would be a factual claim about the operator's actions
   * that nothing here knows to be true, and it would send the recipient into a
   * conversation starting from a false premise.
   *
   * Nor is it the retryable `error` state. Retrying is exactly what cannot
   * help: the service will still be the wrong service on the next tap.
   */
  | "studio_managed"
  | "unsupported_offer"
  /**
   * The studio is not taking NEW-client bookings at all (admission `closed`, or
   * unreadable). 0204's `invited_book` refuses even a valid invitation there, so
   * no times are shown and nothing is consumed. Says nothing about the offer.
   */
  | "admission_closed"
  /**
   * Same refusal, but the mode could NOT be read. Fails closed like `admission_closed`,
   * and must not claim the studio is closed.
   */
  | "admission_unreadable"
  | "declined"
  /**
   * 0325: the answers command said the invitation is not live (or the token is not valid) although the page could still read it. Says only that
   * it is no longer active: not that it expired, was revoked, used or declined, and nothing about proof.
   */
  | "no_longer_active";

export type InvitationViewState =
  | { kind: "loading" }
  | {
      kind: "proof";
      presentation: OfferPresentation;
      windowDescription: string;
      stage: UnprovenProofStage;
      notice?: ProofNotice;
    }
  | {
      kind: "offer";
      presentation: OfferPresentation;
      days: readonly OfferedDay[];
      windowDescription: string;
      refusal?: BookingRefusal;
      phoneRequired?: boolean;
      bookingNotice?: string;
      noTimeDays?: string[];
      inviteOpenUntil?: string;
    }
  | { kind: "closed"; reason: InvitationClosedReason; presentation: OfferPresentation | null }
  | { kind: "booked"; presentation: OfferPresentation; startLabel: string; dateLabel: string }
  /** `keptOnList` is true only when 0319 returned the entry to waiting. */
  | { kind: "declined"; keptOnList?: boolean; answered?: "answers" | "withdrawal" }
  | { kind: "error"; retryable: boolean };

export function slotWithinScope(
  scope: InvitationScope,
  studioTimezone: string,
  slot: OfferedSlot,
): boolean {
  const startsAt = new Date(slot.start);
  if (Number.isNaN(startsAt.getTime())) return false;
  const decision = evaluateInvitationScope({
    scope,
    requestedServiceId: scope.serviceId,
    requestedStartsAt: startsAt,
    studioTimezone,
    localDateString,
    localDayOfWeek,
  });
  return decision.ok;
}

export function filterSlotsToScope(
  scope: InvitationScope,
  studioTimezone: string,
  slots: readonly OfferedSlot[],
): OfferedSlot[] {
  return slots.filter((s) => slotWithinScope(scope, studioTimezone, s));
}

export function groupSlotsByDay(
  studioTimezone: string,
  slots: readonly OfferedSlot[],
): OfferedDay[] {
  const byDate = new Map<string, OfferedSlot[]>();
  for (const slot of slots) {
    const at = new Date(slot.start);
    if (Number.isNaN(at.getTime())) continue;
    const date = localDateString(at, studioTimezone);
    const bucket = byDate.get(date);
    if (bucket) bucket.push(slot);
    else byDate.set(date, [slot]);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([date, daySlots]) => {
      const sorted = [...daySlots].sort((x, y) =>
        x.start < y.start ? -1 : x.start > y.start ? 1 : 0,
      );
      const [first, ...rest] = sorted;
      if (!first) return [];
      return [{ date, dateLabel: formatSlotDayLabel(date), slots: [first, ...rest] as NonEmptySlots }];
    });
}

export function openUntil(expiresAt: string, tz: string): { inviteOpenUntil?: string } {
  const at = new Date(expiresAt);
  if (Number.isNaN(at.getTime())) return {};
  return { inviteOpenUntil: invitationExpiryLabel(at, tz) };
}

export function formatSlotDayLabel(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(d);
}

const WEEKDAY_LABELS: Record<number, string> = {
  0: "Sundays",
  1: "Mondays",
  2: "Tuesdays",
  3: "Wednesdays",
  4: "Thursdays",
  5: "Fridays",
  6: "Saturdays",
};

export function describeScopeWindow(scope: InvitationScope): string {
  const from = formatLocalDateLabel(scope.startDate);
  const to = formatLocalDateLabel(scope.endDate);
  const span = from === to ? from : `${from} – ${to}`;

  const weekdays = scope.allowedWeekdays;
  if (weekdays === null || weekdays === undefined) return span;
  if (weekdays.length === 0) return "No days are currently offered";

  const named = [...weekdays]
    .sort((a, b) => a - b)
    .map((d) => WEEKDAY_LABELS[d])
    .filter((label): label is string => typeof label === "string");
  if (named.length === 0) return span;
  return `${named.join(", ")}, ${span}`;
}

export type RecipientContext = {
  resolve: ResolveOutcome | null;
  presentation: OfferPresentation | null;
  proof: ProofStage;
  slots: readonly OfferedSlot[];
  booked: { startLabel: string; dateLabel: string } | null;
  declined: boolean;
  bookingRefusal?: BookingRefusal;
  proofNotice?: ProofNotice;
  phoneNeeded?: boolean;
  bookingNotice?: string;
  noTimeDays?: string[];
};

export function deriveInvitationViewState(ctx: RecipientContext): InvitationViewState {
  if (ctx.declined) return { kind: "declined" };
  if (ctx.booked && ctx.presentation) {
    return {
      kind: "booked",
      presentation: ctx.presentation,
      startLabel: ctx.booked.startLabel,
      dateLabel: ctx.booked.dateLabel,
    };
  }

  const resolve = ctx.resolve;
  if (resolve === null) return { kind: "loading" };

  switch (resolve.kind) {
    case "expired":
      return { kind: "closed", reason: "expired", presentation: ctx.presentation };
    case "released":
      return { kind: "closed", reason: "revoked", presentation: ctx.presentation };
    case "already_redeemed":
      return { kind: "closed", reason: "booking_outcome_unknown", presentation: ctx.presentation };
    case "declined":
      return { kind: "closed", reason: "declined", presentation: ctx.presentation };
    case "invalid_token":
    case "unscoped":
      return { kind: "error", retryable: false };
    case "unavailable":
      return { kind: "error", retryable: true };
    case "live": {
      if (!ctx.presentation) return { kind: "loading" };
      const scope = resolve.invitation.scope;
      const windowDescription = describeScopeWindow(scope);

      if (ctx.proof.kind !== "proven") {
        return {
          kind: "proof",
          presentation: ctx.presentation,
          windowDescription,
          stage: ctx.proof,
          ...(ctx.proofNotice ? { notice: ctx.proofNotice } : {}),
        };
      }

      const slots = filterSlotsToScope(scope, ctx.presentation.studioTimezone, ctx.slots);
      return {
        kind: "offer",
        presentation: ctx.presentation,
        days: groupSlotsByDay(ctx.presentation.studioTimezone, slots),
        windowDescription,
        ...(ctx.bookingRefusal ? { refusal: ctx.bookingRefusal } : {}),
        ...(ctx.phoneNeeded ? { phoneRequired: true } : {}),
        ...(ctx.bookingNotice ? { bookingNotice: ctx.bookingNotice } : {}),
        ...(ctx.noTimeDays && ctx.noTimeDays.length > 0 ? { noTimeDays: ctx.noTimeDays } : {}),
        ...openUntil(resolve.invitation.expiresAt, ctx.presentation.studioTimezone),
      };
    }
  }
}

export function proofStageFromBegin(outcome: BeginProofOutcome): ProofStage {
  switch (outcome.kind) {
    case "challenge_issued":
      return { kind: "sent", maskedContact: outcome.maskedContact, expiresAt: outcome.expiresAt };
    case "unavailable":
      return { kind: "unavailable", retryable: true };
    case "invalid_token":
    case "not_live":
    case "invalid_input":
      return { kind: "unavailable", retryable: false };
    default:
      return assertNeverBeginOutcome(outcome);
  }
}

function assertNeverBeginOutcome(outcome: never): ProofStage {
  void outcome;
  return { kind: "unavailable", retryable: false };
}

export function proofStageFromComplete(
  outcome: CompleteProofOutcome,
  previous: { maskedContact: string; expiresAt: string },
): ProofStage {
  switch (outcome.kind) {
    case "verified":
      return { kind: "proven" };
    case "unavailable":
      return { kind: "unavailable", retryable: true };

    case "not_live":
    case "invalid_token":
      return { kind: "unavailable", retryable: false };

    case "wrong_challenge":
    case "no_challenge":
    case "challenge_expired":
    case "too_many_attempts":
    case "recipient_changed":
    case "invalid_input":
      return { kind: "failed", reason: outcome.kind, ...previous };

    default:
      return assertNeverCompleteOutcome(outcome);
  }
}

function assertNeverCompleteOutcome(outcome: never): ProofStage {
  void outcome;
  return { kind: "unavailable", retryable: false };
}

export function isProofLapse(
  outcome: RedeemOutcome | DeclineOutcome,
): outcome is Extract<RedeemOutcome, { kind: "proof_required" | "proof_expired" | "proof_invalid" }> {
  return (
    outcome.kind === "proof_required" ||
    outcome.kind === "proof_expired" ||
    outcome.kind === "proof_invalid"
  );
}
