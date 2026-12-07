import type {
  MobileVerificationProvider,
  VerificationCheckOutcome,
  VerificationStartOutcome,
} from "./types";

export class FailClosedMobileVerificationProvider implements MobileVerificationProvider {
  async start(): Promise<VerificationStartOutcome> {
    return "unavailable";
  }

  async check(): Promise<VerificationCheckOutcome> {
    return "unavailable";
  }
}
