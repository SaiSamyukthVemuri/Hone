import "server-only";
import { createHash } from "node:crypto";
import { FakeSmsProvisioningProvider } from "./fake-provider";
import { statusReadsOpen, type TwilioAccount } from "../twilio-account";
import { twilioCampaignStatusReader } from "./twilio-provider";
import type { SubaccountProvider } from "./twilio-subaccounts";
import type { CampaignStatusReader } from "./types";


const fake = new FakeSmsProvisioningProvider();

export function fakeSmsProvisioningProvider(studioId?: string, account?: TwilioAccount): FakeSmsProvisioningProvider {
  // Constraint: Kappa runs many processes and numbers are unique, so each studio has its own series.
  if (studioId && process.env.KAPPA_OWNER_ACCEPTANCE === "true") {
    if (account) console.info(JSON.stringify({ event: "sms_simulated_provider", account }));
    return new FakeSmsProvisioningProvider({}, studioId);
  }
  return fake;
}

// Constraint: a made-up subaccount follows from its reference, so a second press finds the same one.
export const fakeSubaccountProvider: SubaccountProvider = {
  findByReference: async () => ({ ok: true, accountSids: [] }),
  create: async (reference) => ({ ok: true, accountSid: `AC${createHash("sha256").update(reference).digest("hex").slice(0, 32)}` }),
};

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
