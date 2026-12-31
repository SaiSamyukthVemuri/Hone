import "server-only";
import type { UsSetupAccess } from "./us-texting-access";
import { fenceProviderMutations } from "./provider/fenced";
import { STUDIO_NOT_ALLOWLISTED, studioMaySetUpTexts } from "./studio-allowlist";
import { STUDIO_SMS_PAUSED, studioSmsPaused } from "./studio-pause";
import type { NumberPlan } from "./number-plan";
import { tellNumberBought, tellNumberLimit } from "./number-purchase-alerts";
import { normalizePhoneForSms } from "./twilio";
import {
  SEARCH_LIMITS,
  TOLL_FREE_E164,
  type AvailableNumberCandidate,
  type SenderNumberType,
  type ProviderErrorCode,
  type SmsProvisioningProvider,
} from "./provider/types";



export type ClaimResult =
  | "claimed"
  | "claim_held"
  | "already_active"
  | "number_mismatch"
  | "not_claimable"
  | "not_a_member"
  | "not_owner"
  | "studio_not_found"
  | "invalid_input";

export type ClaimRow = {
  result: ClaimResult;
  senderId: string | null;
  claimKey: string | null;
  senderStatus: string | null;
  leaseGeneration: number | null;
};

export type FinalizeResult =
  | "activated"
  | "provisioned_untested"
  | "already_active"
  | "conflict"
  | "lease_lost"
  | "claim_not_found"
  | "not_provisioning"
  | "invalid_input";

export type ParkResult =
  | "awaiting_verification"
  | "already_awaiting"
  | "already_active"
  | "conflict"
  | "lease_lost"
  | "claim_not_found"
  | "not_provisioning"
  | "not_toll_free"
  | "invalid_input";

export type AttemptErrorCode =
  | ProviderErrorCode
  | "finalize_failed"
  | "finalize_conflict"
  | "sender_account_mismatch"
  | "lease_lost";

export type FailResult =
  | "failed"
  | "lease_lost"
  | "already_active"
  | "not_provisioning"
  | "claim_not_found"
  | "invalid_input";

export type PurchaseAnswer = "allowed" | "reconcile" | "no_plan" | "day_limit" | "held_limit" | "lease_lost" | "unreadable";
export type PurchasePermission = { answer: PurchaseAnswer; boughtToday: number | null; heldNow: number | null };

export interface ProvisioningStore {
  recordRefusal?(input: {
    studioId: string;
    claimKey: string;
    leaseGeneration: number;
    httpStatus: number;
    refusalCode: number;
  }): Promise<boolean>;

  allowPurchase(input: { studioId: string; claimKey: string; leaseGeneration: number }): Promise<PurchasePermission>;

  claim(input: {
    studioId: string;
    actorUserId: string;
    country: string;
    areaCode: string | null;
    phoneNumber: string;
  }): Promise<ClaimRow>;

  finalize(input: {
    studioId: string;
    claimKey: string;
    leaseGeneration: number;
    phoneNumber: string;
    phoneNumberSid: string;
    messagingServiceSid: string;
    testOk: boolean;
  }): Promise<FinalizeResult>;

  fail(input: {
    studioId: string;
    claimKey: string;
    leaseGeneration: number;
    errorCode: AttemptErrorCode;
  }): Promise<FailResult>;

  parkForVerification(input: {
    studioId: string;
    claimKey: string;
    leaseGeneration: number;
    phoneNumber: string;
    phoneNumberSid: string;
    messagingServiceSid: string;
  }): Promise<ParkResult>;

  renewLease(input: {
    studioId: string;
    claimKey: string;
    leaseGeneration: number;
    phoneNumber: string;
  }): Promise<boolean>;

  releaseUnpurchased(input: {
    studioId: string;
    actorUserId: string;
    senderId: string;
    claimKey: string;
    leaseGeneration: number;
  }): Promise<ReleaseResult>;
}

export type ReleaseResult =
  | "released"
  | "sender_changed"
  | "not_releasable"
  | "no_live_sender"
  | "not_a_member"
  | "not_owner"
  | "invalid_input";


export const AUTHORIZATION_REFUSALS = [
  "not_a_member",
  "not_owner",
  "studio_not_found",
] as const;

export function isAuthorizationRefusal(result: ClaimResult): boolean {
  return (AUTHORIZATION_REFUSALS as readonly string[]).includes(result);
}


export type SearchOutcome =
  | { ok: true; candidates: AvailableNumberCandidate[] }
  | { ok: false; reason: ProviderErrorCode | "not_authorized" | "invalid_input" };

export async function searchAvailableSenderNumbers(input: {
  provider: SmsProvisioningProvider;
  country: string;
  areaCode?: string | null;
  limit?: number;
  numberType?: SenderNumberType;
}): Promise<SearchOutcome> {
  const country = input.country?.trim().toUpperCase() ?? "";
  if (!/^[A-Z]{2}$/.test(country)) {
    return { ok: false, reason: "invalid_input" };
  }
  const areaCode = input.areaCode?.trim() || null;
  if (areaCode !== null && !/^[0-9]{2,5}$/.test(areaCode)) {
    return { ok: false, reason: "invalid_input" };
  }

  const limit = Math.min(
    SEARCH_LIMITS.max,
    Math.max(SEARCH_LIMITS.min, input.limit ?? SEARCH_LIMITS.max),
  );

  const result = await input.provider.searchAvailableNumbers({
    country,
    areaCode,
    limit,
    numberType: input.numberType ?? "local",
  });
  if (!result.ok) return { ok: false, reason: result.code };
  return { ok: true, candidates: result.candidates.slice(0, limit) };
}


export type ProvisionOutcome =
  | {
      ok: true;
      result: "activated";
      senderId: string;
      phoneNumber: string;
      adopted: boolean;
    }
  | { ok: true; result: "already_active"; senderId: string }
  | { ok: true; result: "awaiting_verification"; senderId: string; phoneNumber: string; adopted: boolean }
  | {
      ok: false;
      result: "refused";
      reason: ClaimResult | typeof STUDIO_NOT_ALLOWLISTED | typeof STUDIO_SMS_PAUSED | "no_paid_plan" | "plan_unreadable" | "number_limit";
    }
  | {
      ok: false;
      result: "in_progress";
      senderId: string | null;
    }
  | {
      ok: false;
      result: "lease_lost";
      senderId: string | null;
    }
  | {
      ok: false;
      result: "failed";
      reason: AttemptErrorCode | FinalizeResult;
      retryable: boolean;
      mayOwnUnfinalizedResources: boolean;
      parked: boolean;
      parkResult: FailResult;
      identifiersRecorded: boolean;
      identifierResult: FinalizeResult | null;
      claimReleased?: true;
    };

export type ProvisionInput = {
  usAccess?: UsSetupAccess;
  recoverySenderId?: string;
  store: ProvisioningStore;
  provider: SmsProvisioningProvider;
  studioId: string;
  studioCreatedAt: string;
  actorUserId: string;
  country: string;
  areaCode?: string | null;
  phoneNumber: string;
  inboundWebhookUrl: string;
  statusCallbackUrl: string;
  testDestination: string;
  serviceLabel: string;
  testBody: string;
  planForPurchase: () => Promise<NumberPlan>;
};

export async function provisionStudioSmsSender(
  input: ProvisionInput,
): Promise<ProvisionOutcome> {
  const chosenNumber = normalizePhoneForSms(input.phoneNumber);

  if (!chosenNumber) {
    return { ok: false, result: "refused", reason: "invalid_input" };
  }

  if (!studioMaySetUpTexts(input)) {
    return { ok: false, result: "refused", reason: STUDIO_NOT_ALLOWLISTED };
  }
  if (input.usAccess && (input.country !== "US" || !TOLL_FREE_E164.test(chosenNumber)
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
    areaCode: input.areaCode?.trim() || null,
    phoneNumber: chosenNumber,
  });

  if (claim.result === "already_active") {
    return { ok: true, result: "already_active", senderId: claim.senderId ?? "" };
  }

  if (claim.result === "not_claimable" && claim.senderStatus === "awaiting_verification" && claim.senderId) {
    return { ok: true, result: "awaiting_verification", senderId: claim.senderId, phoneNumber: chosenNumber, adopted: false };
  }

  if (claim.result === "claim_held") {
    return { ok: false, result: "in_progress", senderId: claim.senderId };
  }

  if (claim.result !== "claimed") {
    return { ok: false, result: "refused", reason: claim.result };
  }

  const claimKey = claim.claimKey;
  const senderId = claim.senderId;
  const leaseGeneration = claim.leaseGeneration;
  if (!claimKey || !senderId || leaseGeneration === null) {
    return {
      ok: false,
      result: "failed",
      reason: "provider_error_unspecified",
      retryable: false,
      mayOwnUnfinalizedResources: false,
      parked: false,
      parkResult: "invalid_input",
      identifiersRecorded: false,
      identifierResult: null,
    };
  }

  const failWith = async (
    code: AttemptErrorCode,
    retryable: boolean,
    mayOwn: boolean,
  ): Promise<ProvisionOutcome> => {
    const parked = await input.store.fail({
      studioId: input.studioId,
      claimKey,
      leaseGeneration,
      errorCode: code,
    });

    if (wrote(parked)) return displaced();

    if (parked === "already_active") {
      return { ok: true, result: "already_active", senderId };
    }

    return {
      ok: false,
      result: "failed",
      reason: code,
      retryable,
      mayOwnUnfinalizedResources: mayOwn,
      parked: parked === "failed",
      parkResult: parked,
      identifiersRecorded: false,
      identifierResult: null,
    };
  };

  const displaced = (): ProvisionOutcome => ({
    ok: false,
    result: "lease_lost",
    senderId,
  });

  const provider = fenceProviderMutations(input.provider, () =>
    input.store.renewLease({
      studioId: input.studioId,
      claimKey,
      leaseGeneration,
      phoneNumber: chosenNumber,
    }),
  );

  const wrote = (result: string): result is "lease_lost" => result === "lease_lost";

  if (input.recoverySenderId && input.recoverySenderId !== senderId) return displaced();

  // Constraint: 0226 releases only a claim the provider shows owns nothing, so look under the key before parking it.
  const releaseTakenNumber = async (): Promise<ProvisionOutcome> => {
    const owned = await provider.lookupResourcesByClaim(claimKey);
    if (!owned.ok && owned.code === "lease_lost") return displaced();
    const ownsNothing = owned.ok && owned.found.phoneNumberSid === null && owned.found.phoneNumber === null
      && owned.found.messagingServiceSid === null;
    const failed = await failWith("number_no_longer_available", false, !ownsNothing);
    if (!ownsNothing || failed.result !== "failed" || failed.parkResult !== "failed") return failed;
    const released = await input.store.releaseUnpurchased({
      studioId: input.studioId,
      actorUserId: input.actorUserId,
      senderId,
      claimKey,
      leaseGeneration,
    });
    return released === "released" ? { ...failed, claimReleased: true } : failed;
  };

  const existing = await provider.lookupResourcesByClaim(claimKey);
  if (!existing.ok) {
    if (existing.code === "lease_lost") return displaced();
    return failWith(existing.code, existing.retryable, true);
  }

  let phoneNumberSid = existing.found.phoneNumberSid;
  let phoneNumber = existing.found.phoneNumber;
  let messagingServiceSid = existing.found.messagingServiceSid;
  const adopted = phoneNumberSid !== null;

  // Constraint: Legacy US recovery may adopt a matching purchase but must never buy a local number.
  if (input.recoverySenderId && (!phoneNumberSid || phoneNumber !== chosenNumber)) {
    return failWith("provider_error_unspecified", true, true);
  }
  if (phoneNumberSid ? phoneNumber !== chosenNumber : phoneNumber !== null || messagingServiceSid !== null) {
    return failWith("provider_resource_mismatch", false, true);
  }
  if (!phoneNumberSid) {
    const availability = await provider.isNumberAvailable({
      country: input.country.trim().toUpperCase(),
      phoneNumber: chosenNumber,
    });
    if (!availability.ok) {
      if (availability.code === "lease_lost") return displaced();
      return failWith(availability.code, availability.retryable, false);
    }
    if (!availability.available) return releaseTakenNumber();

    // Constraint: a purchase that Twilio reported late sits here under an older key, so no second one is bought.
    const held = await provider.accountHoldsNumber();
    if (!held.ok) {
      if (held.code === "lease_lost") return displaced();
      return failWith(held.code, held.retryable, true);
    }
    if (held.holds) return failWith("provider_resource_mismatch", false, true);

    // Constraint: recheck the plan under the purchase lock after preparation, even on a retry.
    const purchaseRefusal = async (): Promise<ProvisionOutcome | null> => {
      const plan = await input.planForPurchase();
      if (plan !== "ok") {
        const stopped = await failWith("purchase_refused", true, false);
        return stopped.result === "failed" ? { ok: false, result: "refused", reason: plan === "no_plan" ? "no_paid_plan" : "plan_unreadable" } : stopped;
      }
      const permission = await input.store.allowPurchase({ studioId: input.studioId, claimKey, leaseGeneration });
      if (permission.answer === "allowed") return null;
      if (permission.answer === "lease_lost") return displaced();
      if (permission.answer === "reconcile") return failWith("provider_resource_mismatch", false, true);
      if (permission.answer === "unreadable") return failWith("provider_unavailable", true, true);
      if (permission.answer !== "no_plan") await tellNumberLimit(permission.answer, permission);
      const stopped = await failWith("purchase_refused", true, false);
      if (stopped.result !== "failed") return stopped;
      return { ok: false, result: "refused", reason: permission.answer === "no_plan" ? "no_paid_plan" : "number_limit" };
    };

    let declined: ProvisionOutcome | null = null;
    const purchase = await provider.purchaseNumber({
      claimKey,
      phoneNumber: chosenNumber,
      ...(input.usAccess ? {
        recordRefusal: async (httpStatus: number, refusalCode: number) =>
          (await input.store.recordRefusal?.({ studioId: input.studioId, claimKey, leaseGeneration, httpStatus, refusalCode })) === true,
      } : {}),
      authorize: async () => {
        declined = await purchaseRefusal();
        return declined === null;
      },
    });
    if (declined) return declined;
    if (!purchase.ok) {
      if (purchase.code === "lease_lost") return displaced();
      if (purchase.code === "number_no_longer_available") return releaseTakenNumber();
      const ambiguous = purchase.code !== "purchase_refused" && purchase.code !== "provider_not_configured";
      return failWith(purchase.code, purchase.retryable, ambiguous);
    }
    phoneNumberSid = purchase.phoneNumberSid;
    phoneNumber = purchase.phoneNumber;
  }

  if (!phoneNumber || !phoneNumberSid) {
    return failWith("provider_response_unparseable", false, true);
  }
  if (phoneNumber !== chosenNumber) return failWith("provider_resource_mismatch", false, true);
  // Constraint: also for a purchase whose answer was lost and that this try found; the claim makes it one alert.
  await tellNumberBought(input.studioId, claimKey);

  if (!messagingServiceSid) {
    const service = await provider.createMessagingService({
      claimKey,
      serviceLabel: input.serviceLabel,
    });
    if (!service.ok) {
      if (service.code === "lease_lost") return displaced();
      return failWith(service.code, service.retryable, true);
    }
    messagingServiceSid = service.messagingServiceSid;
  }

  const attach = await provider.attachNumberToService({
    messagingServiceSid,
    phoneNumberSid,
    phoneNumber,
  });
  if (!attach.ok) {
    if (attach.code === "lease_lost") return displaced();
    return failWith(attach.code, attach.retryable, true);
  }

  const inbound = await provider.configureInboundWebhook({
    messagingServiceSid,
    inboundWebhookUrl: input.inboundWebhookUrl,
  });
  if (!inbound.ok) {
    if (inbound.code === "lease_lost") return displaced();
    return failWith(inbound.code, inbound.retryable, true);
  }

  const status = await provider.configureStatusCallback({
    messagingServiceSid,
    statusCallbackUrl: input.statusCallbackUrl,
  });
  if (!status.ok) {
    if (status.code === "lease_lost") return displaced();
    return failWith(status.code, status.retryable, true);
  }

  if (TOLL_FREE_E164.test(phoneNumber)) {
    // Constraint: a toll-free number cannot text until its verification is approved, so it waits without a test text.
    const parkedForVerification = await input.store.parkForVerification({
      studioId: input.studioId,
      claimKey,
      leaseGeneration,
      phoneNumber,
      phoneNumberSid,
      messagingServiceSid,
    });
    if (parkedForVerification === "awaiting_verification" || parkedForVerification === "already_awaiting") {
      return { ok: true, result: "awaiting_verification", senderId, phoneNumber, adopted };
    }
    if (parkedForVerification === "already_active") return { ok: true, result: "already_active", senderId };
    if (wrote(parkedForVerification)) return displaced();
    const parked = await failWith(
      parkedForVerification === "conflict" ? "finalize_conflict" : "finalize_failed",
      parkedForVerification !== "conflict",
      true,
    );
    if (parked.result !== "failed") return parked;
    return { ...parked, identifierResult: null };
  }

  const test = await provider.sendProvisioningTest({
    messagingServiceSid,
    to: input.testDestination,
    body: input.testBody,
  });

  if (!test.ok) {
    if (test.code === "lease_lost") return displaced();
    const parkedIdentifiers = await input.store.finalize({
      studioId: input.studioId,
      claimKey,
      leaseGeneration,
      phoneNumber,
      phoneNumberSid,
      messagingServiceSid,
      testOk: false,
    });
    if (wrote(parkedIdentifiers)) return displaced();

    const identifiersRecorded =
      parkedIdentifiers === "provisioned_untested" ||
      parkedIdentifiers === "already_active";

    const parked = await failWith(test.code, test.retryable, true);
    if (parked.result !== "failed") return parked;

    return {
      ...parked,
      identifiersRecorded,
      identifierResult: parkedIdentifiers,
    };
  }

  const finalized = await input.store.finalize({
    studioId: input.studioId,
    claimKey,
    leaseGeneration,
    phoneNumber,
    phoneNumberSid,
    messagingServiceSid,
    testOk: true,
  });

  if (finalized === "activated" || finalized === "already_active") {
    return {
      ok: true,
      result: "activated",
      senderId,
      phoneNumber,
      adopted,
    };
  }

  if (wrote(finalized)) {
    return displaced();
  }

  const parked = await failWith(
    finalized === "conflict" ? "finalize_conflict" : "finalize_failed",
    finalized !== "conflict",
    true,
  );
  if (parked.result !== "failed") return parked;

  return {
    ok: false,
    result: "failed",
    reason: finalized,
    retryable: finalized !== "conflict",
    mayOwnUnfinalizedResources: true,
    parked: parked.result === "failed" ? parked.parked : false,
    parkResult: parked.result === "failed" ? parked.parkResult : "invalid_input",
    identifiersRecorded: false,
    identifierResult: finalized,
  };
}
