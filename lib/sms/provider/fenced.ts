import "server-only";
import { providerError, type SmsProvisioningProvider } from "./types";

export const BILLABLE_OR_MUTATING_EFFECTS = [
  "purchaseNumber",
  "createMessagingService",
  "attachNumberToService",
  "configureInboundWebhook",
  "configureStatusCallback",
  "sendProvisioningTest",
] as const;

export const CLAIM_SCOPED_READS = [
  "isNumberAvailable",
  "lookupResourcesByClaim",
  "lookupOwnedNumber",
  "accountHoldsNumber",
  "readMessagingServiceConfig",
] as const;

export const PRE_CLAIM_READS = ["searchAvailableNumbers"] as const;

export const FENCED_PROVIDER_OPERATIONS = [
  ...BILLABLE_OR_MUTATING_EFFECTS,
  ...CLAIM_SCOPED_READS,
] as const;

export type LeaseFence = () => Promise<boolean>;

export function fenceProviderMutations(
  provider: SmsProvisioningProvider,
  fence: LeaseFence,
): SmsProvisioningProvider {
  async function guarded<T>(
    effect: () => Promise<T>,
  ): Promise<T | ReturnType<typeof providerError>> {
    if (!(await fence())) return providerError("lease_lost", false);
    return effect();
  }

  return {
    name: provider.name,

    searchAvailableNumbers: (input) => provider.searchAvailableNumbers(input),

    isNumberAvailable: (input) => guarded(() => provider.isNumberAvailable(input)),
    lookupResourcesByClaim: (claimKey) =>
      guarded(() => provider.lookupResourcesByClaim(claimKey)),
    lookupOwnedNumber: (input) => guarded(() => provider.lookupOwnedNumber(input)),
    accountHoldsNumber: () => guarded(() => provider.accountHoldsNumber()),
    readMessagingServiceConfig: (input) =>
      guarded(() => provider.readMessagingServiceConfig(input)),

    purchaseNumber: (input) => guarded(() => provider.purchaseNumber(input)),
    createMessagingService: (input) =>
      guarded(() => provider.createMessagingService(input)),
    attachNumberToService: (input) =>
      guarded(() => provider.attachNumberToService(input)),
    configureInboundWebhook: (input) =>
      guarded(() => provider.configureInboundWebhook(input)),
    configureStatusCallback: (input) =>
      guarded(() => provider.configureStatusCallback(input)),
    sendProvisioningTest: (input) =>
      guarded(() => provider.sendProvisioningTest(input)),
  };
}
