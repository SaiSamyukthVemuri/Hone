// Constraint: a booking can succeed even when its reply is lost, so a refused retry is not proof that nothing was booked.
export const EARLIER_ATTEMPT_MAY_HAVE_BOOKED =
  "Your earlier attempt may have gone through. Check your email or contact the studio before choosing another time.";

export function refusedBookingMessage(error: string, earlierReplyLost: boolean): string {
  return earlierReplyLost ? `${error} ${EARLIER_ATTEMPT_MAY_HAVE_BOOKED}` : error;
}
