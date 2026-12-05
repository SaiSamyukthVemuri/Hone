import type { Client, Studio, SmsType } from "@/lib/types/database";
import { normalizePhoneForSms } from "./twilio";
import { STUDIO_NOT_ALLOWLISTED, studioMaySendSms } from "./studio-allowlist";

// ---------------------------------------------------------------------------
// Shared consent gate
// ---------------------------------------------------------------------------

export type ConsentGateInput = {
  studio: Pick<
    Studio,
    // PR #155: "id" is included on the studio Pick so the SMS failure
    // path can stamp studio_id on the ops_alerts row without a second
    // DB roundtrip. The consent-gate logic itself only consults the
    // three send_*_sms toggles; "id" is metadata for downstream
    // logSmsFailure / recordOpsAlert calls.
    | "id"
    | "send_confirmation_sms"
    | "send_24h_sms_reminders"
    | "send_2h_sms_reminders"
  >;
  client: Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at"> & {
    /**
     * Who recorded the row's opt-out. Only an opt-out the caller PROVES came from a Twilio STOP ('twilio_stop') is handed on to the
     * keyword ledger (0410), where a START can lift it; every other opt-out (a practitioner's, or one whose source the caller did not
     * read) stays terminal here.
     */
    sms_opt_out_source?: string | null;
  };
  smsType: SmsType;
};

type ConsentGateResult =
  | { ok: true; normalizedPhone: string }
  | { ok: false; reason: string };

/**
 * Centralizes the gate every SMS send must clear before we even
 * attempt to claim. Returns the normalized phone on success so the
 * caller does not have to re-normalize.
 */
export function passesConsentGate(input: ConsentGateInput): ConsentGateResult {
  const { studio, client, smsType } = input;

  // HON-93: only a studio named in HONE_SMS_STUDIO_ALLOWLIST may send on the shared sender (fail closed; lib/sms/studio-allowlist.ts).
  if (!studioMaySendSms(studio.id)) return { ok: false, reason: STUDIO_NOT_ALLOWLISTED };

  const toggleOn =
    smsType === "confirmation"
      ? studio.send_confirmation_sms
      : smsType === "reminder_24h"
        ? studio.send_24h_sms_reminders
        : studio.send_2h_sms_reminders;
  // Only a real boolean true sends. A string, number or object in a switch column (a bad write, a malformed row) fails closed.
  if (toggleOn !== true) return { ok: false, reason: "studio_toggle_off" };

  // A practitioner-recorded withdrawal is the studio's own decision and is never lifted. A Twilio STOP's row stamp is not the authority on
  // the appointment send path: the keyword ledger is (sendOne / sendReminder ask it next, and it holds every such STOP, 0410 backfill
  // included), so a START to the same sender can restore texting there.
  if (client.sms_opted_out_at && client.sms_opt_out_source !== "twilio_stop") {
    return { ok: false, reason: "client_opted_out" };
  }
  if (!client.sms_consent_at) {
    return { ok: false, reason: "client_no_consent" };
  }
  const normalized = normalizePhoneForSms(client.phone ?? null);
  if (!normalized) return { ok: false, reason: "invalid_phone" };

  return { ok: true, normalizedPhone: normalized };
}

/** True when a confirmation SMS to this client would clear the full gate. */
export function confirmationSmsWillPass(
  studio: ConsentGateInput["studio"] | Record<string, unknown>,
  client: ConsentGateInput["client"],
): boolean {
  return passesConsentGate({
    studio: studio as ConsentGateInput["studio"],
    client,
    smsType: "confirmation",
  }).ok;
}
