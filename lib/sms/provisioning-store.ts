import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ConfirmedClaim } from "./owner-consent";
import { checkSenderAccount } from "./sender-account";
import { matchesUsSetup, type UsSetupAccess } from "./us-texting-access";
import { numberInScope, numberPlanException } from "./studio-allowlist";
import type { TwilioAccount } from "./twilio-account";
import type {
  ClaimResult,
  ClaimRow,
  FailResult,
  FinalizeResult,
  ParkResult,
  ProvisioningStore,
  PurchaseAnswer,
  PurchasePermission,
  ReleaseResult,
} from "./provisioning";

export const CLAIM_RESULTS: readonly ClaimResult[] = [
  "claimed",
  "claim_held",
  "already_active",
  "number_mismatch",
  "not_claimable",
  "not_a_member",
  "not_owner",
  "studio_not_found",
  "invalid_input",
];

export const FINALIZE_RESULTS: readonly FinalizeResult[] = [
  "activated",
  "provisioned_untested",
  "already_active",
  "conflict",
  "lease_lost",
  "claim_not_found",
  "not_provisioning",
  "invalid_input",
];

export const PARK_RESULTS: readonly ParkResult[] = [
  "awaiting_verification",
  "already_awaiting",
  "already_active",
  "conflict",
  "lease_lost",
  "claim_not_found",
  "not_provisioning",
  "not_toll_free",
  "invalid_input",
];

export const FAIL_RESULTS: readonly FailResult[] = [
  "failed",
  "lease_lost",
  "already_active",
  "not_provisioning",
  "claim_not_found",
  "invalid_input",
];

export const RELEASE_RESULTS: readonly ReleaseResult[] = [
  "released",
  "sender_changed",
  "not_releasable",
  "no_live_sender",
  "not_a_member",
  "not_owner",
  "invalid_input",
];

export const PURCHASE_ANSWERS: readonly PurchaseAnswer[] = ["allowed", "reconcile", "no_plan", "day_limit", "held_limit", "lease_lost"];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function firstRow(data: unknown): Record<string, unknown> | null {
  if (Array.isArray(data)) return data.length > 0 ? asRecord(data[0]) : null;
  return asRecord(data);
}

export function createProvisioningStore(
  admin: SupabaseClient,
  account: TwilioAccount,
  usAccess?: UsSetupAccess,
  confirmedClaim?: ConfirmedClaim,
): ProvisioningStore {
  return {
    async claim(input): Promise<ClaimRow> {
      const refused: ClaimRow = {
        result: "invalid_input",
        senderId: null,
        claimKey: null,
        senderStatus: null,
        leaseGeneration: null,
      };
      if (!confirmedClaim) return refused;
      const unknown: ClaimRow = { ...refused, result: "not_claimable" };
      const response = await confirmedClaim(input).catch(() => null);
      if (response === "owner_changed") return refused;
      if (!response || response.error || !Array.isArray(response.data) || response.data.length !== 1) return unknown;
      const row = firstRow(response.data);
      if (!row) return unknown;

      const result = row.result;
      if (
        typeof result !== "string" ||
        !(CLAIM_RESULTS as readonly string[]).includes(result)
      ) {
        return unknown;
      }

      const claim: ClaimRow = {
        result: result as ClaimResult,
        senderId: asNullableString(row.sender_id),
        claimKey: asNullableString(row.claim_key),
        senderStatus: asNullableString(row.sender_status),
        leaseGeneration:
          typeof row.lease_generation === "number" ? row.lease_generation : null,
      };
      if (claim.result !== "claimed") return claim;
      if (!claim.senderId || !claim.claimKey || claim.senderStatus !== "provisioning" ||
          claim.leaseGeneration === null || !Number.isSafeInteger(claim.leaseGeneration) || claim.leaseGeneration < 1) return unknown;
      const stored = await checkSenderAccount(admin, account, { studioId: input.studioId });
      if (stored === "same") return claim;
      // Security: a claim not proved to be this account's ends here; only a failed read may be tried again.
      if (claim.claimKey && claim.leaseGeneration !== null) {
        await this.fail({ studioId: input.studioId, claimKey: claim.claimKey, leaseGeneration: claim.leaseGeneration, errorCode: stored === "unreadable" || stored === "not_applied" ? "provider_unavailable" : "sender_account_mismatch" });
      }
      return { ...refused, result: "not_claimable", senderId: claim.senderId, senderStatus: claim.senderStatus };
    },

    async finalize(input): Promise<FinalizeResult> {
      const { data, error } = await admin.rpc(
        "finalize_studio_sms_provisioning",
        {
          p_studio_id: input.studioId,
          p_claim_key: input.claimKey,
          p_lease_generation: input.leaseGeneration,
          p_phone_number: input.phoneNumber,
          p_phone_number_sid: input.phoneNumberSid,
          p_messaging_service_sid: input.messagingServiceSid,
          p_test_ok: input.testOk,
        },
      );
      if (error) return "invalid_input";
      if (
        typeof data !== "string" ||
        !(FINALIZE_RESULTS as readonly string[]).includes(data)
      ) {
        return "invalid_input";
      }
      return data as FinalizeResult;
    },

    async parkForVerification(input): Promise<ParkResult> {
      const { data, error } = await admin.rpc("park_studio_sms_toll_free_for_verification", {
        p_studio_id: input.studioId,
        p_claim_key: input.claimKey,
        p_lease_generation: input.leaseGeneration,
        p_phone_number: input.phoneNumber,
        p_phone_number_sid: input.phoneNumberSid,
        p_messaging_service_sid: input.messagingServiceSid,
      });
      if (error || typeof data !== "string" || !(PARK_RESULTS as readonly string[]).includes(data)) return "invalid_input";
      return data as ParkResult;
    },

    async fail(input): Promise<FailResult> {
      const { data, error } = await admin.rpc("fail_studio_sms_provisioning", {
        p_studio_id: input.studioId,
        p_claim_key: input.claimKey,
        p_lease_generation: input.leaseGeneration,
        p_error_code: input.errorCode,
      });
      if (error) return "invalid_input";
      if (
        typeof data !== "string" ||
        !(FAIL_RESULTS as readonly string[]).includes(data)
      ) {
        return "invalid_input";
      }
      return data as FailResult;
    },

    async recordRefusal(input): Promise<boolean> {
      if (!usAccess || account.owner !== "hone" || !matchesUsSetup(usAccess, input.studioId, usAccess.ownerUserId)) return false;
      const { data, error } = await admin.rpc("record_us_number_purchase_refusal", {
        p_studio_id: input.studioId,
        p_claim_key: input.claimKey,
        p_lease_generation: input.leaseGeneration,
        p_http_status: input.httpStatus,
        p_refusal_code: input.refusalCode,
      });
      return error === null && data === true;
    },

    // Constraint: an answer that is lost or unknown buys nothing.
    async allowPurchase(input): Promise<PurchasePermission> {
      // Constraint: confirm the selected studio before every purchase claim, including retries.
      const selected = usAccess
        ? account.owner === "hone" && matchesUsSetup(usAccess, input.studioId, usAccess.ownerUserId)
        : numberInScope(input.studioId);
      if (!selected) return { answer: "unreadable", boughtToday: null, heldNow: null };
      const { data, error } = await admin.rpc("allow_studio_number_purchase", {
        p_studio_id: input.studioId,
        p_claim_key: input.claimKey,
        p_lease_generation: input.leaseGeneration,
        p_needs_no_plan: !usAccess && numberPlanException(input.studioId),
      });
      const row = error ? null : firstRow(data);
      const answer = PURCHASE_ANSWERS.find((known) => known === row?.answer);
      const count = (value: unknown) => (typeof value === "number" ? value : null);
      return answer ? { answer, boughtToday: count(row!.bought_today), heldNow: count(row!.held_now) } : { answer: "unreadable", boughtToday: null, heldNow: null };
    },

    async renewLease(input): Promise<boolean> {
      const { data, error } = await admin.rpc("renew_studio_sms_lease", {
        p_studio_id: input.studioId,
        p_claim_key: input.claimKey,
        p_lease_generation: input.leaseGeneration,
        p_phone_number: input.phoneNumber,
      });
      if (error) return false;
      return data === true;
    },

    async releaseUnpurchased(input): Promise<ReleaseResult> {
      const { data, error } = await admin.rpc("release_unpurchased_studio_sms_claim", {
        p_studio_id: input.studioId,
        p_actor_user_id: input.actorUserId,
        p_expected_sender_id: input.senderId,
        p_claim_key: input.claimKey,
        p_lease_generation: input.leaseGeneration,
      });
      if (error || typeof data !== "string" || !(RELEASE_RESULTS as readonly string[]).includes(data)) return "invalid_input";
      return data as ReleaseResult;
    },
  };
}
