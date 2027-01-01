export const VERIFICATION_START_OUTCOMES = [
  "started",
  "refused",
  "rate_limited",
  "unavailable",
] as const;

export type VerificationStartOutcome = (typeof VERIFICATION_START_OUTCOMES)[number];

export const VERIFICATION_CHECK_OUTCOMES = [
  "approved",
  "rejected",
  "rate_limited",
  "unavailable",
] as const;

export type VerificationCheckOutcome = (typeof VERIFICATION_CHECK_OUTCOMES)[number];

export type VerificationDestination = { e164: string; studioId: string };

export interface MobileVerificationProvider {
  start(destination: VerificationDestination): Promise<VerificationStartOutcome>;
  check(
    destination: VerificationDestination,
    code: string,
  ): Promise<VerificationCheckOutcome>;
}
