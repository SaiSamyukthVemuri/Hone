export function waitlistTimesFeedbackEnabled(): boolean {
  return process.env.WAITLIST_TIMES_FEEDBACK === "1";
}

export const TIMES_FEEDBACK_NOTE_MAX = 500;
