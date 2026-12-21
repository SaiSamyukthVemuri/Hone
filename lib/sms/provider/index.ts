import "server-only";
import { FakeSmsProvisioningProvider } from "./fake-provider";
import { twilioProvisioningProvider } from "./twilio-provider";
import type { SmsProvisioningProvider } from "./types";


const REAL_PROVIDER_FLAG = "HONE_SMS_PROVISIONING_LIVE";

const fake = new FakeSmsProvisioningProvider();

export function fakeSmsProvisioningProvider(studioId?: string): FakeSmsProvisioningProvider {
  // Constraint: Kappa runs many processes and numbers are unique, so each studio has its own series.
  if (studioId && process.env.KAPPA_OWNER_ACCEPTANCE === "true") return new FakeSmsProvisioningProvider({}, studioId);
  return fake;
}

export function liveProvisioningArmed(): boolean {
  return (
    process.env[REAL_PROVIDER_FLAG] === "true" &&
    Boolean(process.env.TWILIO_ACCOUNT_SID) &&
    Boolean(process.env.TWILIO_AUTH_TOKEN)
  );
}

export function resolveProvisioningProvider(): SmsProvisioningProvider {
  return liveProvisioningArmed() ? twilioProvisioningProvider : fake;
}

export { FakeSmsProvisioningProvider } from "./fake-provider";
export {
  twilioCampaignStatusReader,
  twilioCustomerProfileProvider,
  twilioProvisioningProvider,
  twilioTollfreeInquiryStarter,
} from "./twilio-provider";
export * from "./types";
