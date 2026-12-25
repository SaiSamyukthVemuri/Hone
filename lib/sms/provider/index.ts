import "server-only";
import { FakeSmsProvisioningProvider } from "./fake-provider";
import { registrationCredentials, statusReadsOpen, type TwilioAccount } from "../twilio-account";
import { twilioCampaignStatusReader, twilioProvisioningProvider } from "./twilio-provider";
import type { CampaignStatusReader, SmsProvisioningProvider } from "./types";


const fake = new FakeSmsProvisioningProvider();

export function fakeSmsProvisioningProvider(studioId?: string, account?: TwilioAccount): FakeSmsProvisioningProvider {
  // Constraint: Kappa runs many processes and numbers are unique, so each studio has its own series.
  if (studioId && process.env.KAPPA_OWNER_ACCEPTANCE === "true") {
    if (account) console.info(JSON.stringify({ event: "sms_simulated_provider", account }));
    return new FakeSmsProvisioningProvider({}, studioId);
  }
  return fake;
}

export function liveProvisioningArmed(account: TwilioAccount): boolean {
  return registrationCredentials(account) !== null;
}

export function resolveProvisioningProvider(account: TwilioAccount): SmsProvisioningProvider {
  return liveProvisioningArmed(account) ? twilioProvisioningProvider(account) : fake;
}

export function campaignStatusReaderFor(account: TwilioAccount): CampaignStatusReader | null {
  return statusReadsOpen(account) ? twilioCampaignStatusReader(account) : null;
}

export { FakeSmsProvisioningProvider } from "./fake-provider";
export {
  twilioCampaignStatusReader,
  twilioCustomerProfileProvider,
  twilioProvisioningProvider,
  twilioTollfreeInquiryStarter,
} from "./twilio-provider";
export * from "./types";
