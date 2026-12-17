export function waitlistDeclineAnswersEnabled(): boolean {
  return process.env.WAITLIST_DECLINE_ANSWERS === "1";
}
