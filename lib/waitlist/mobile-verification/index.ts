import "server-only";
import { FakeMobileVerificationProvider } from "./fake-provider";
import { FailClosedMobileVerificationProvider } from "./fail-closed-provider";
import { liveMobileVerificationArmed } from "./arming";
import { TwilioVerifyProvider } from "./twilio-verify-provider";
import type { MobileVerificationProvider } from "./types";

const fake = new FakeMobileVerificationProvider();
const failClosed = new FailClosedMobileVerificationProvider();
const twilioVerify = new TwilioVerifyProvider();

export function fakeMobileVerificationProvider(): FakeMobileVerificationProvider {
  return fake;
}

export { liveMobileVerificationArmed } from "./arming";
export { syntheticMobileVerificationProvider } from "./synthetic-provider";

export function resolveMobileVerificationProvider(): MobileVerificationProvider {
  if (!liveMobileVerificationArmed()) return failClosed;
  return twilioVerify;
}

export { FakeMobileVerificationProvider, FAKE_VERIFICATION_CODE } from "./fake-provider";
export { FailClosedMobileVerificationProvider } from "./fail-closed-provider";
export { TwilioVerifyProvider } from "./twilio-verify-provider";
export type {
  MobileVerificationProvider,
  VerificationCheckOutcome,
  VerificationDestination,
  VerificationStartOutcome,
} from "./types";
