import "server-only";
import type { UsSetupAccess } from "./us-texting-access";
import { fenceProviderMutations } from "./provider/fenced";
import { TOLL_FREE_E164, type SmsProvisioningProvider } from "./provider/types";
import { canonicalClaimPhoneNumber } from "./claim-phone-number";
import { STUDIO_NOT_ALLOWLISTED, studioMaySetUpTexts } from "./studio-allowlist";
import { STUDIO_SMS_PAUSED, studioSmsPaused } from "./studio-pause";
import { safeResourceId } from "./provider/association";
import type { NumberAssociation } from "./provider/types";
import type {
  AttemptErrorCode,
  FailResult,
  FinalizeResult,
  ProvisioningStore,
} from "./provisioning";


export type AdoptionOutcome =
  | { ok: true; result: "adopted"; senderId: string; phoneNumber: string }
  | { ok: true; result: "awaiting_verification"; senderId: string; phoneNumber: string }
  | { ok: true; result: "already_active"; senderId: string }
  | { ok: false; result: "refused"; reason: string }
  | { ok: false; result: "in_progress"; senderId: string | null }
  | { ok: false; result: "lease_lost"; senderId: string | null }
  | {
      ok: false;
      result: "failed";
      reason: AttemptErrorCode | AdoptionRefusal;
      retryable: boolean;
      parked: boolean;
      parkResult: FailResult;
      identifiersRecorded: boolean;
      identifierResult: FinalizeResult | null;
      discovered?: { association: NumberAssociation["kind"]; safeServiceIds: string[] };
      configurationMismatch?: Array<"inbound_webhook" | "status_callback">;
    };

export type AdoptionRefusal =
  | "number_not_owned_by_account"
  | "number_not_in_named_service"
  | "number_in_other_service"
  | "number_association_ambiguous"
  | "number_association_unavailable"
  | "provider_configuration_required"
  | "provider_number_mismatch"
  | "provider_test_sender_mismatch";

export type AdoptionInput = {
  usAccess?: UsSetupAccess;
  recoverySenderId?: string;
  store: ProvisioningStore;
  provider: SmsProvisioningProvider;
  studioId: string;
  studioCreatedAt: string;
  actorUserId: string;
  country: string;
  phoneNumber: string;
  messagingServiceSid: string;
  requiredInboundWebhookUrl: string;
  requiredStatusCallbackUrl: string;
  testDestination: string;
  testBody: string;
};

export async function adoptExistingStudioSmsSender(
  input: AdoptionInput,
): Promise<AdoptionOutcome> {
  const phoneNumber = canonicalClaimPhoneNumber(input.phoneNumber);
  if (!phoneNumber) {
    return { ok: false, result: "refused", reason: "invalid_input" };
  }

  if (!studioMaySetUpTexts(input)) {
    return { ok: false, result: "refused", reason: STUDIO_NOT_ALLOWLISTED };
  }
  if (input.usAccess && (input.country !== "US" || !TOLL_FREE_E164.test(phoneNumber) || !input.recoverySenderId
      || (await input.usAccess.recheck("setup")) !== "ok")) {
    return { ok: false, result: "refused", reason: STUDIO_NOT_ALLOWLISTED };
  }
  if (await studioSmsPaused(input.studioId)) {
    return { ok: false, result: "refused", reason: STUDIO_SMS_PAUSED };
  }

  const claim = await input.store.claim({
    studioId: input.studioId,
    actorUserId: input.actorUserId,
    country: input.country.trim().toUpperCase(),
    areaCode: null,
    phoneNumber,
  });

  if (input.recoverySenderId && claim.senderId !== input.recoverySenderId) {
    return { ok: false, result: "refused", reason: "not_claimable" };
  }
  if (claim.result === "already_active") {
    return { ok: true, result: "already_active", senderId: claim.senderId ?? "" };
  }
  if (claim.result === "claim_held") {
    return { ok: false, result: "in_progress", senderId: claim.senderId };
  }
  if (claim.result !== "claimed") {
    return { ok: false, result: "refused", reason: claim.result };
  }

  const claimKey = claim.claimKey;
  const leaseGeneration = claim.leaseGeneration;
  const senderId = claim.senderId;
  if (!claimKey || leaseGeneration === null || !senderId) {
    return { ok: false, result: "refused", reason: "not_claimable" };
  }

  const provider = fenceProviderMutations(input.provider, () =>
    input.store.renewLease({
      studioId: input.studioId,
      claimKey,
      leaseGeneration,
      phoneNumber,
    }),
  );

  const failWith = async (
    reason: AttemptErrorCode | AdoptionRefusal,
    retryable: boolean,
    detail: {
      discovered?: { association: NumberAssociation["kind"]; safeServiceIds: string[] };
      configurationMismatch?: Array<"inbound_webhook" | "status_callback">;
      identifierResult?: FinalizeResult;
    } = {},
  ): Promise<AdoptionOutcome> => {
    const parked = await input.store.fail({
      studioId: input.studioId,
      claimKey,
      leaseGeneration,
      errorCode: storeCodeFor(reason),
    });
    if (parked === "lease_lost") {
      return { ok: false, result: "lease_lost", senderId };
    }
    if (parked === "already_active") {
      return { ok: true, result: "already_active", senderId };
    }
    return {
      ok: false,
      result: "failed",
      reason,
      retryable,
      parked: parked === "failed",
      parkResult: parked,
      identifiersRecorded:
        detail.identifierResult === "activated" ||
        detail.identifierResult === "already_active" ||
        detail.identifierResult === "provisioned_untested",
      identifierResult: detail.identifierResult ?? null,
      ...detail,
    };
  };

  const facts = await provider.lookupOwnedNumber({
    phoneNumber,
    expectedMessagingServiceSid: input.messagingServiceSid,
  });
  if (!facts.ok) {
    if (facts.code === "lease_lost") return { ok: false, result: "lease_lost", senderId };
    return failWith(facts.code, facts.retryable);
  }

  const { phoneNumberSid, phoneNumber: reported, association } = facts.facts;

  if (!phoneNumberSid) {
    return failWith("number_not_owned_by_account", false);
  }
  if (reported !== phoneNumber) {
    return failWith("provider_number_mismatch", false);
  }

  switch (association.kind) {
    case "in_expected_service":
      break;
    case "in_other_service":
      return failWith("number_in_other_service", false, {
        discovered: {
          association: "in_other_service",
          safeServiceIds: [safeResourceId(association.messagingServiceSid)],
        },
      });
    case "not_associated":
      return failWith("number_not_in_named_service", false, {
        discovered: { association: "not_associated", safeServiceIds: [] },
      });
    case "ambiguous":
      return failWith("number_association_ambiguous", false, {
        discovered: {
          association: "ambiguous",
          safeServiceIds: association.messagingServiceSids.map(safeResourceId),
        },
      });
    case "unavailable":
      return failWith("number_association_unavailable", true, {
        discovered: { association: "unavailable", safeServiceIds: [] },
      });
  }

  const current = await provider.readMessagingServiceConfig({
    messagingServiceSid: input.messagingServiceSid,
  });
  if (!current.ok) {
    if (current.code === "lease_lost") return { ok: false, result: "lease_lost", senderId };
    return failWith(current.code, current.retryable);
  }

  const mismatched: Array<"inbound_webhook" | "status_callback"> = [];
  if (current.config.inboundRequestUrl !== input.requiredInboundWebhookUrl) {
    mismatched.push("inbound_webhook");
  }
  if (current.config.statusCallbackUrl !== input.requiredStatusCallbackUrl) {
    mismatched.push("status_callback");
  }
  if (mismatched.length > 0) {
    return failWith("provider_configuration_required", false, {
      configurationMismatch: mismatched,
    });
  }

  if (TOLL_FREE_E164.test(phoneNumber)) {
    // Constraint: a toll-free number cannot text until its verification is approved, so it waits without a test text.
    const parkedForVerification = await input.store.parkForVerification({
      studioId: input.studioId,
      claimKey,
      leaseGeneration,
      phoneNumber,
      phoneNumberSid,
      messagingServiceSid: input.messagingServiceSid,
    });
    if (parkedForVerification === "awaiting_verification" || parkedForVerification === "already_awaiting") {
      return { ok: true, result: "awaiting_verification", senderId, phoneNumber };
    }
    if (parkedForVerification === "already_active") return { ok: true, result: "already_active", senderId };
    if (parkedForVerification === "lease_lost") return { ok: false, result: "lease_lost", senderId };
    return failWith(parkedForVerification === "conflict" ? "finalize_conflict" : "finalize_failed", parkedForVerification !== "conflict");
  }

  const test = await provider.sendProvisioningTest({
    messagingServiceSid: input.messagingServiceSid,
    fromPhoneNumber: phoneNumber,
    to: input.testDestination,
    body: input.testBody,
  });

  if (!test.ok) {
    if (test.code === "lease_lost") return { ok: false, result: "lease_lost", senderId };
    const parked = await input.store.finalize({
      studioId: input.studioId,
      claimKey,
      leaseGeneration,
      phoneNumber,
      phoneNumberSid,
      messagingServiceSid: input.messagingServiceSid,
      testOk: false,
    });
    if (parked === "lease_lost") return { ok: false, result: "lease_lost", senderId };
      return failWith(test.code, test.retryable, { identifierResult: parked });
  }

  if (test.sentFrom !== null && test.sentFrom !== phoneNumber) {
    const parkedIdentifiers = await input.store.finalize({
      studioId: input.studioId,
      claimKey,
      leaseGeneration,
      phoneNumber,
      phoneNumberSid,
      messagingServiceSid: input.messagingServiceSid,
      testOk: false,
    });
    if (parkedIdentifiers === "lease_lost") return { ok: false, result: "lease_lost", senderId };
    return failWith("provider_test_sender_mismatch", false, {
      identifierResult: parkedIdentifiers,
    });
  }

  const finalized = await input.store.finalize({
    studioId: input.studioId,
    claimKey,
    leaseGeneration,
    phoneNumber,
    phoneNumberSid,
    messagingServiceSid: input.messagingServiceSid,
    testOk: true,
  });

  if (finalized === "activated" || finalized === "already_active") {
    return { ok: true, result: "adopted", senderId, phoneNumber };
  }
  if (finalized === "lease_lost") {
    return { ok: false, result: "lease_lost", senderId };
  }
  return failWith(
    finalized === "conflict" ? "finalize_conflict" : "finalize_failed",
    finalized !== "conflict",
    { identifierResult: finalized },
  );
}

export const REFUSAL_TO_STORE_CODE: Record<AdoptionRefusal, AttemptErrorCode> = {
  number_not_owned_by_account: "provider_resource_mismatch",
  number_not_in_named_service: "provider_resource_mismatch",
  number_in_other_service: "provider_resource_mismatch",
  number_association_ambiguous: "provider_resource_mismatch",
  provider_number_mismatch: "provider_resource_mismatch",
  provider_configuration_required: "provider_resource_mismatch",
  number_association_unavailable: "provider_unavailable",
  provider_test_sender_mismatch: "provider_resource_mismatch",
};

function storeCodeFor(reason: AttemptErrorCode | AdoptionRefusal): AttemptErrorCode {
  return reason in REFUSAL_TO_STORE_CODE
    ? REFUSAL_TO_STORE_CODE[reason as AdoptionRefusal]
    : (reason as AttemptErrorCode);
}
