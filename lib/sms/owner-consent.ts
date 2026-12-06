import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// HON-93 (Sam, 6 Dec, option B): the studio OWNER's consent to number setup, recorded durably before any number is claimed.
// Distinct from a client's SMS consent and from the STOP/START ledger: its own table (0425 studio_sms_sender_owner_consents) and its own
// command, no shared semantics. The owner's TEST number is never stored. The command re-derives that the user is the studio's active
// owner, and in the same transaction makes the confirmed texting name and HELP contact the studio's current ones (studio_sms_identities).

export type OwnerConsentRecord = {
  studioId: string;
  ownerUserId: string;
  version: string;
  /** The exact statements the owner was shown, as the server rendered them. */
  text: { testText: string; clientsOptIn: string };
  acceptedTestText: boolean;
  acceptedClientsOptIn: boolean;
  action: "select" | "connect";
  /** Confirmed by the owner in the same step (Sam, 6 Dec, option A); already validated and normalized. */
  smsDisplayName: string;
  helpContact: string;
};

export interface OwnerConsentRecorder {
  /** ok only when the row is durably written. Anything else refuses the claim. */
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
