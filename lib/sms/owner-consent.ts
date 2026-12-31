import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ProvisioningStore } from "./provisioning";

export type OwnerConsentRecord = {
  studioId: string;
  ownerUserId: string;
  version: string;
  text: { testText: string; clientsOptIn: string };
  acceptedTestText: boolean;
  acceptedClientsOptIn: boolean;
  action: "select" | "connect";
  smsDisplayName: string;
  helpContact: string;
};

export interface OwnerConsentRecorder {
  record(input: OwnerConsentRecord): Promise<{ ok: true; consentId: string } | { ok: false }>;
}

export type ReviewedSender = { id: string; updated_at: string };
export type ConfirmedClaim = (input: Parameters<ProvisioningStore["claim"]>[0]) => Promise<"owner_changed" | { data: unknown; error: unknown }>;

function agreement(input: OwnerConsentRecord) {
  return {
    p_consent_version: input.version,
    p_text_test_text: input.text.testText,
    p_text_clients_opt_in: input.text.clientsOptIn,
    p_accepted_test_text: input.acceptedTestText,
    p_accepted_clients_opt_in: input.acceptedClientsOptIn,
    p_action: input.action,
    p_sms_display_name: input.smsDisplayName,
    p_help_contact: input.helpContact,
  };
}

export function createOwnerConsentRecorder(admin: SupabaseClient): OwnerConsentRecorder & {
  forClaim(input: OwnerConsentRecord, recovery: ReviewedSender | null): ConfirmedClaim;
} {
  return {
    forClaim(input, recovery) {
      const { studioId, ownerUserId } = input;
      const terms = agreement(input);
      const senderId = recovery?.id ?? null;
      const updatedAt = recovery?.updated_at ?? null;
      return async (request) => {
        if (request.studioId !== studioId || request.actorUserId !== ownerUserId) return "owner_changed";
        // Security: the agreement and HELP contact commit only with a successful claim, including on retries.
        return admin.rpc("claim_confirmed_studio_sms_sender", {
          p_studio_id: studioId,
          p_actor_user_id: ownerUserId,
          p_country: request.country,
          p_requested_area_code: request.areaCode,
          p_phone_number: request.phoneNumber,
          p_recovery_sender_id: senderId,
          p_recovery_updated_at: updatedAt,
          ...terms,
        });
      };
    },
    async record(input) {
      try {
        const { data, error } = await admin.rpc("record_studio_sms_sender_owner_consent", {
          p_studio_id: input.studioId,
          p_owner_user_id: input.ownerUserId,
          ...agreement(input),
        });
        const row = Array.isArray(data) ? (data[0] as { result?: unknown; consent_id?: unknown } | undefined) : undefined;
        if (error || row?.result !== "recorded" || typeof row.consent_id !== "string") return { ok: false };
        return { ok: true, consentId: row.consent_id };
      } catch {
        return { ok: false };
      }
    },
  };
}
