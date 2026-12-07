import { CAPACITY_EXHAUSTED_COPY, NO_CAPACITY_COPY, NOT_YET_AVAILABLE_COPY } from "@/lib/waitlist/invitation-capacity";

export type BookingScope = {
  serviceId: string;
  windowDays: number;
  allowedWeekdays: ReadonlyArray<number> | null;
};

export type InviteToBookInput = {
  entryId: string;
  scope: BookingScope;
  beyondEstimate?: boolean;
  // NO WINDOW. Level 3 is a FIXED 48-hour opportunity: the adapter supplies
  // `WAIT_INVITATION_TTL_HOURS` and no caller may name one. This field used to
  // be `expiresInHours: number` with a 1..168 bound, which is what let the
  // composer offer 24/48/72/168/custom.
};

export type ResendInvitationInput = {
  entryId: string;
  scope: BookingScope;
  // NO WINDOW, for the same reason as above — and it matters MORE here, not
  // less. `resendInvitation` is unimplemented and issues nothing today, so the
  // field was harmless; it would have handed the first real implementation a
  // window to choose, reintroducing the defect on a surface nobody was watching.
};

export type EntryOnlyInput = { entryId: string };

export const INVITE_TO_BOOK_FAILURES = [
  "not_owner",
  "not_a_member",
  "not_found",
  "not_waiting",
  "not_claimed",
  "already_invited",
  "not_releasable",
  "not_requeueable",
  "already_active",
  "not_invited",
  "not_expired",
  "already_redeemed",
  "already_removed",
  "release_required",
  "not_removable",
  "invalid_input",
  "invalid_ttl",
  "unknown_studio",
  "not_admissible",
  "no_admission_round",
  "admission_round_full",
  "no_capacity",
  "estimate_unreadable",
  "needs_estimate_confirmation",
  "not_yet_available",
  "previously_declined",
  "pending_owner_review",
  "scope_not_supported",
  "unavailable",
] as const;

export type InviteToBookFailure = (typeof INVITE_TO_BOOK_FAILURES)[number];

export type InvitationDeliveryState = "accepted" | "unknown" | "refused";

export const INVITATION_DELIVERY_STATES = [
  "accepted",
  "unknown",
  "refused",
] as const;

export type DefiniteInviteToBookRefusal = Exclude<InviteToBookFailure, "unavailable">;

export type InvitationOutcome =
  | {
      state: "committed";
      expiresAt: string;
      delivery: InvitationDeliveryState;
    }
  | { state: "refused"; code: DefiniteInviteToBookRefusal }
  | { state: "indeterminate"; code: "unavailable" };

export const INDETERMINATE_ADMISSION: InvitationOutcome = Object.freeze({
  state: "indeterminate",
  code: "unavailable",
});

export const INDETERMINATE_ADMISSION_COPY =
  "We couldn't confirm whether the invitation was created. Check the waitlist before trying again.";

export const INVITATION_DELIVERY_COPY: Record<InvitationDeliveryState, string> = {
  accepted: "Invitation created. The email was accepted for delivery.",
  unknown: "Invitation created, but delivery could not be confirmed.",
  refused: "Invitation created, but the email was not accepted for delivery.",
};

export function deliveryStateFrom(value: unknown): InvitationDeliveryState {
  return (INVITATION_DELIVERY_STATES as ReadonlyArray<string>).includes(
    value as string,
  )
    ? (value as InvitationDeliveryState)
    : "unknown";
}

export type InvitationNoticeTone = "success" | "warning" | "error";

export type InvitationNotice = {
  tone: InvitationNoticeTone;
  message: string;
  needsConfirmation?: boolean;
  invitationExists: boolean;
};

export const BEYOND_ESTIMATE_CONFIRM_TEXT =
  "No estimated consultation availability remains. Invite this person anyway? They may find no appointments available.";
export const ESTIMATE_UNREADABLE_COPY = "Couldn\u2019t check availability. Please try again.";

export const PENDING_OWNER_REVIEW_COPY =
  "This person has a response waiting for your review. Follow up below before inviting them again.";

export const PREVIOUSLY_DECLINED_COPY =
  "No invitation was created: they already said this window didn't work. Change the dates or days and send a different window.";

export function invitationRefusalCopy(code: DefiniteInviteToBookRefusal): string {
  switch (code) {
    case "already_invited":
      return "No invitation was created: this person already has a live invitation.";
    case "already_redeemed":
      return "No invitation was created: this invitation has already been redeemed.";
    case "not_owner":
    case "not_a_member":
      return "No invitation was created: you do not have permission to invite from this waitlist.";
    case "not_found":
      return "No invitation was created: this waitlist entry no longer exists.";

    case "no_admission_round":
      return CAPACITY_EXHAUSTED_COPY;
    case "admission_round_full":
      return CAPACITY_EXHAUSTED_COPY;
    case "no_capacity":
      return NO_CAPACITY_COPY;
    case "estimate_unreadable":
      return ESTIMATE_UNREADABLE_COPY;
    case "needs_estimate_confirmation":
      return BEYOND_ESTIMATE_CONFIRM_TEXT;
    case "not_yet_available":
      return NOT_YET_AVAILABLE_COPY;
    case "pending_owner_review":
      return PENDING_OWNER_REVIEW_COPY;
    case "previously_declined":
      return PREVIOUSLY_DECLINED_COPY;
    default:
      return "No invitation was created. Please try again, or contact support if this continues.";
  }
}

export const INVITE_ADMISSION_CLOSED_COPY =
  "No invitation was created. New-client admission is set to Closed, and the update that lets invited people book while it is Closed isn’t in place yet, so people you invite couldn’t book. Don’t switch to Waitlist to work around this: that would also let the public join. See Settings → Booking.";

export const INVITE_CLOSED_INVITED_ONLY_COPY =
  "New-client admission is Closed. New clients can’t book or join your waitlist online. People you invite here can still book, using the link and code in their invitation.";

export const INVITE_ADMISSION_CLOSED_BANNER_COPY =
  "New-client admission is set to Closed, and the update that lets invited people book while it is Closed isn’t in place yet, so people you invite couldn’t book. Don’t switch to Waitlist to work around this: that would also let the public join. See Settings → Booking.";

export const INVITE_ADMISSION_UNREADABLE_COPY =
  "We couldn’t check new-client admission, so invitations are paused. Check Settings → Booking.";

export function invitationNoticeFor(
  outcome: InvitationOutcome | null,
  reason?: "malformed_submission" | "admission_closed" | "admission_unreadable",
): InvitationNotice {
  if (outcome === null) {
    return {
      tone: "error",
      message:
        reason === "malformed_submission"
          ? "No invitation was created: the form was incomplete. Check the service and try again."
          : reason === "admission_closed"
            ? INVITE_ADMISSION_CLOSED_COPY
            : reason === "admission_unreadable"
              ? INVITE_ADMISSION_UNREADABLE_COPY
              : "No invitation was created.",
      invitationExists: false,
    };
  }
  if (outcome.state === "committed") {
    return {
      tone: outcome.delivery === "accepted" ? "success" : "warning",
      message: INVITATION_DELIVERY_COPY[outcome.delivery],
      invitationExists: true,
    };
  }
  if (outcome.state === "refused") {
    return {
      tone: "error",
      message: invitationRefusalCopy(outcome.code),
      invitationExists: false,
      ...(outcome.code === "needs_estimate_confirmation" ? { needsConfirmation: true } : {}),
    };
  }
  return {
    tone: "warning",
    message: INDETERMINATE_ADMISSION_COPY,
    invitationExists: false,
  };
}

export type EntryOutcome = { ok: true } | { ok: false; code: InviteToBookFailure };

export const ADMIT_VOCABULARY_REVIEWED_AT =
  "519cfe6cf7e3281d4c445a35f34653c10b054100";

export const INTEGRATION_INPUT_REVALIDATION_OBLIGATION =
  "A narrower TypeScript type is not a browser guarantee: #689 must re-validate " +
  "every submitted field server-side, and existence, tenancy and eligibility " +
  "remain the database's to decide.";

export const INTEGRATION_EXHAUSTIVENESS_OBLIGATION =
  "At assembly time, compare the actual #685 result vocabulary against the " +
  "adapter disposition table; any unmapped current result is RED.";

export const ADMIT_SERVER_SUCCESS = "admitted" as const;

export const ADMIT_SERVER_REFUSALS = [
  "unknown_studio",
  "not_found",
  "not_admissible",

  "not_waiting",
  "invalid_input",

  "no_round_open",
  "round_full",
  "no_capacity",
  "invalid_fit",
  "invalid_service",
  "invalid_scope_dates",
  "invalid_weekdays",
  "already_declined_offer",

  "already_invited",
  "invalid_ttl",
  "not_claimed",

  "pending_owner_review",
] as const;

export type AdmitServerRefusal = (typeof ADMIT_SERVER_REFUSALS)[number];
export type AdmitServerResult = typeof ADMIT_SERVER_SUCCESS | AdmitServerRefusal;

export const ADMIT_REFUSAL_PRESENTATION: Record<
  AdmitServerRefusal,
  DefiniteInviteToBookRefusal
> = {
  unknown_studio: "unknown_studio",
  not_admissible: "not_admissible",
  not_found: "not_found",
  not_waiting: "not_waiting",
  not_claimed: "not_claimed",
  already_invited: "already_invited",
  invalid_input: "invalid_input",
  invalid_ttl: "invalid_ttl",
  invalid_service: "scope_not_supported",
  invalid_scope_dates: "scope_not_supported",
  invalid_weekdays: "scope_not_supported",
  no_round_open: "no_admission_round",
  round_full: "admission_round_full",
  no_capacity: "no_capacity",
  invalid_fit: "invalid_input",
  already_declined_offer: "previously_declined",
  pending_owner_review: "pending_owner_review",
};

const WIRE_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})$/;

export function isWireInstant(value: unknown): value is string {
  if (typeof value !== "string") return false;

  const match = WIRE_INSTANT_RE.exec(value);
  if (match === null) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (hour > 23 || minute > 59 || second > 59) return false;

  const civil = new Date(Date.UTC(year, month - 1, day));
  if (
    civil.getUTCFullYear() !== year ||
    civil.getUTCMonth() !== month - 1 ||
    civil.getUTCDate() !== day
  ) {
    return false;
  }

  return !Number.isNaN(Date.parse(value));
}

export function admitResultToOutcome(
  result: unknown,
  expiresAt: unknown,
  delivery: unknown,
): InvitationOutcome {
  if (typeof result !== "string") return INDETERMINATE_ADMISSION;

  if (result === ADMIT_SERVER_SUCCESS) {
    return isWireInstant(expiresAt)
      ? { state: "committed", expiresAt, delivery: deliveryStateFrom(delivery) }
      : INDETERMINATE_ADMISSION;
  }

  return Object.prototype.hasOwnProperty.call(ADMIT_REFUSAL_PRESENTATION, result)
    ? { state: "refused", code: ADMIT_REFUSAL_PRESENTATION[result as AdmitServerRefusal] }
    : INDETERMINATE_ADMISSION;
}

export type AdapterCapabilities = {
  enforcesScope: boolean;
  canResend: boolean;
  canCancel: boolean;
  canReturnToWaitlist: boolean;
  canRemove: boolean;
};

export interface WaitlistInvitationAdapter {
  readonly capabilities: AdapterCapabilities;

  inviteToBook(input: InviteToBookInput): Promise<InvitationOutcome>;

  resendInvitation(input: ResendInvitationInput): Promise<InvitationOutcome>;

  cancelInvitation(input: EntryOnlyInput): Promise<EntryOutcome>;

  returnToWaitlist(input: EntryOnlyInput): Promise<EntryOutcome>;

  removeFromWaitlist(input: EntryOnlyInput): Promise<EntryOutcome>;
}

export const NO_ADAPTER_BOUND = null;

export type BoundAdapter = WaitlistInvitationAdapter | typeof NO_ADAPTER_BOUND;

export const RESEND_MINTS_A_NEW_LINK =
  "Replacing the invitation creates a new booking link and starts the expiry window again. The earlier link stops working.";

export const RETURN_TO_WAITLIST_NOTE =
  "Puts them back in the waiting queue with the date they first joined.";

export const CANCEL_CAN_BE_RETURNED = "You can return them to the waitlist; they keep the date they first joined.";

export function adapterMissingReason(actionLabel: string): string {
  return `“${actionLabel}” is not connected yet. The invitation service ships before this becomes available.`;
}

export const SCOPE_UNSUPPORTED_REASON =
  "This studio's invitation service cannot apply a service or booking window yet, so the invitation cannot be sent as written.";
