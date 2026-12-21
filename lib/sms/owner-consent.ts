import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";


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

export function createOwnerConsentRecorder(admin: SupabaseClient): OwnerConsentRecorder {
  return {
    async record(input) {
      try {
        const { data, error } = await admin.rpc("record_studio_sms_sender_owner_consent", {
          p_studio_id: input.studioId,
          p_owner_user_id: input.ownerUserId,
          p_consent_version: input.version,
          p_text_test_text: input.text.testText,
          p_text_clients_opt_in: input.text.clientsOptIn,
          p_accepted_test_text: input.acceptedTestText,
          p_accepted_clients_opt_in: input.acceptedClientsOptIn,
          p_action: input.action,
          p_sms_display_name: input.smsDisplayName,
          p_help_contact: input.helpContact,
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
