import type { Client, Studio, SmsType } from "@/lib/types/database";
import { normalizePhoneForSms } from "./twilio";
import { STUDIO_NOT_ALLOWLISTED, studioMaySendSms } from "./studio-allowlist";


export type ConsentGateInput = {
  studio: Pick<
    Studio,
    | "id"
    | "send_confirmation_sms"
    | "send_24h_sms_reminders"
    | "send_2h_sms_reminders"
  >;
  client: Pick<Client, "phone" | "sms_consent_at" | "sms_opted_out_at"> & {
    sms_opt_out_source?: string | null;
  };
  smsType: SmsType;
};

type ConsentGateResult =
  | { ok: true; normalizedPhone: string }
  | { ok: false; reason: string };

export function passesConsentGate(input: ConsentGateInput): ConsentGateResult {
  const { studio, client, smsType } = input;

  if (!studioMaySendSms(studio.id)) return { ok: false, reason: STUDIO_NOT_ALLOWLISTED };

  const toggleOn =
    smsType === "confirmation"
      ? studio.send_confirmation_sms
      : smsType === "reminder_24h"
        ? studio.send_24h_sms_reminders
        : studio.send_2h_sms_reminders;
  if (toggleOn !== true) return { ok: false, reason: "studio_toggle_off" };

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
