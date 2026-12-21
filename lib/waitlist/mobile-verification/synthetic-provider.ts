import { FAKE_VERIFICATION_CODE } from "./fake-provider";
import type {
  MobileVerificationProvider,
  VerificationCheckOutcome,
  VerificationStartOutcome,
} from "./types";

// Security: synthetic Kappa only, texts nobody; the database binds and expires each challenge.
function onSyntheticKappa(): boolean {
  return process.env.KAPPA_OWNER_ACCEPTANCE === "true";
}

const synthetic: MobileVerificationProvider = {
  async start(): Promise<VerificationStartOutcome> {
    return onSyntheticKappa() ? "started" : "unavailable";
  },
  async check(_destination, code): Promise<VerificationCheckOutcome> {
    if (!onSyntheticKappa()) return "unavailable";
    return code === FAKE_VERIFICATION_CODE ? "approved" : "rejected";
  },
};

export function syntheticMobileVerificationProvider(): MobileVerificationProvider | null {
  return onSyntheticKappa() ? synthetic : null;
}
