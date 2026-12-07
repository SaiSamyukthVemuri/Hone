export const WAITLIST_BOOKING_RESULTS = [
  "created_and_converted",
  "invalid_input",
  "entry_not_found",
  "client_not_found",
  "not_redeemed",
  "recipient_mismatch",
  "scope_ambiguous",
  "scope_service_not_offered",
  "scope_date_out_of_range",
  "scope_weekday_not_allowed",
] as const;

export type WaitlistBookingResult = (typeof WAITLIST_BOOKING_RESULTS)[number];

export const NESTED_APPOINTMENT_PREFIX = "appointment:";
export const NESTED_CONVERSION_PREFIX = "conversion:";
export const INCONSISTENT_APPOINTMENT = "inconsistent:appointment_without_id";

export type NormalizedBookingResult =
  | { kind: "created" }
  /** A refusal the action already knows how to render — the nested booking
   *  command's own vocabulary, unwrapped. */
  | { kind: "booking_refusal"; code: string }
  /** A refusal that belongs to the invitation, not to the calendar. */
  | { kind: "invitation_refusal"; code: WaitlistBookingResult }
  /** Anything this contract does not recognise, INCLUDING a conversion failure
   *  and the inconsistency sentinel. Never a success. */
  | { kind: "unrecognised"; code: string };

export function normalizeWaitlistBookingResult(
  result: string | null,
): NormalizedBookingResult {
  if (result === null) return { kind: "unrecognised", code: "no_result" };

  if (result === "created_and_converted") return { kind: "created" };

  if (result.startsWith(NESTED_APPOINTMENT_PREFIX)) {
    return {
      kind: "booking_refusal",
      code: result.slice(NESTED_APPOINTMENT_PREFIX.length),
    };
  }

  if ((WAITLIST_BOOKING_RESULTS as ReadonlyArray<string>).includes(result)) {
    return { kind: "invitation_refusal", code: result as WaitlistBookingResult };
  }

  return { kind: "unrecognised", code: result };
}
