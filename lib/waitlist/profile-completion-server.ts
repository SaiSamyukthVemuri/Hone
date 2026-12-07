import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type {
  CompleteProfileInput,
  CompletionOutcome,
  ProfileAdapterCapabilities,
} from "@/lib/waitlist/profile-binding-contract";

export const WAIT_04B_CAPABILITIES: ProfileAdapterCapabilities = {
  storesProfileFields: true,

  recordsSmsConsent: true,

  singleLegalName: false,

  verifiesMobile: false,

  supportsCompletionCapability: true,
};

function outcomeFor(result: string | null): CompletionOutcome {
  switch (result) {
    case "accepted":
      return { ok: true };
    case "invalid_submission":
      return { ok: false, code: "invalid_submission" };
    case "refused":
      return { ok: false, code: "not_authorized" };
    case null:
    default:
      return { ok: false, code: "unavailable" };
  }
}

export async function completeWaitlistProfile(
  input: CompleteProfileInput,
): Promise<CompletionOutcome> {
  const { patch } = input;

  if (patch.singleLegalName && WAIT_04B_CAPABILITIES.singleLegalName !== true) {
    return { ok: false, code: "unavailable" };
  }

  const useV2 = WAIT_04B_CAPABILITIES.singleLegalName === true;

  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc(
      useV2 ? "complete_waitlist_profile_by_grant_v2" : "complete_waitlist_profile_by_grant",
      {
      p_raw_token: input.capabilityToken,
      p_first_name: patch.firstName,
      p_last_name: patch.singleLegalName ? "" : patch.lastName,
      p_treatment_area_ids: patch.treatmentAreaIds,
      p_preference: patch.availabilityPreference,
      p_mobile_candidate:
        patch.mobileDisposition === "candidate_supplied" ? patch.mobileCandidate : null,
      p_sms_consent: WAIT_04B_CAPABILITIES.recordsSmsConsent
        ? input.smsOperationalConsent
        : false,
      ...(useV2 ? { p_single_name: patch.singleLegalName === true } : {}),
      },
    );

    if (error) return { ok: false, code: "unavailable" };

    return outcomeFor(typeof data === "string" ? data : null);
  } catch {
    return { ok: false, code: "unavailable" };
  }
}
