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
  | "not_permitted"
  | "unavailable"
  | "note_invalid"
  | "contact_invalid"
  | "feedback_unavailable";

export type ProofNotice =
  | "proof_lapsed"
  | "decline_unavailable"
  | "proof_not_retained";

export type InvitationClosedReason =
  | "expired"
  | "revoked"
  | "already_redeemed"
  | "already_used"
  | "used_contact_studio"
  | "consumed_without_booking"
  | "booking_outcome_unknown"
  | "studio_managed"
  /**
   * HON-83: the studio is suspended on Hone. The invitation is still live and nothing was used;
   * restoring the studio makes the same link work again. Neutral: the recipient is not told why.
   */
  | "studio_unavailable"
  | "unsupported_offer"
  | "admission_closed"
  | "admission_unreadable"
  | "declined"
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
