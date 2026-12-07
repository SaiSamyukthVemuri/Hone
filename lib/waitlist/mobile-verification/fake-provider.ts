import type {
  MobileVerificationProvider,
  VerificationCheckOutcome,
  VerificationDestination,
  VerificationStartOutcome,
} from "./types";

export const FAKE_VERIFICATION_CODE = "000000";

export class FakeMobileVerificationProvider implements MobileVerificationProvider {
  private readonly started = new Set<string>();

  private nextStart: VerificationStartOutcome | null = null;
  private nextCheck: VerificationCheckOutcome | null = null;

  scriptStart(outcome: VerificationStartOutcome): void {
    this.nextStart = outcome;
  }

  scriptCheck(outcome: VerificationCheckOutcome): void {
    this.nextCheck = outcome;
  }

  reset(): void {
    this.started.clear();
    this.nextStart = null;
    this.nextCheck = null;
  }

  async start(destination: VerificationDestination): Promise<VerificationStartOutcome> {
    if (this.nextStart) {
      const scripted = this.nextStart;
      this.nextStart = null;
      if (scripted === "started") this.started.add(destination.e164);
      return scripted;
    }
    this.started.add(destination.e164);
    return "started";
  }

  async check(
    destination: VerificationDestination,
    code: string,
  ): Promise<VerificationCheckOutcome> {
    if (this.nextCheck) {
      const scripted = this.nextCheck;
      this.nextCheck = null;
      return scripted;
    }
    if (!this.started.has(destination.e164)) return "rejected";
    return code === FAKE_VERIFICATION_CODE ? "approved" : "rejected";
  }
}
