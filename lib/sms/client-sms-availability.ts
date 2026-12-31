import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readClientSmsScope, type ClientSmsScope } from "@/lib/sms/client-sms-scope";
import {
  APPOINTMENT_SMS_CONSENT_VERSION,
  appointmentSmsConsentText,
  smsConsentShown,
  type SmsConsentText,
} from "./appointment-sms-copy";
import type { SmsWordingShown } from "./shared-number-hold";

export async function readClientAvailability(admin: SupabaseClient, studioId: string): Promise<ClientSmsScope> {
  try {
    return await readClientSmsScope(admin, studioId);
  } catch {
    return "closed";
  }
}

export function availabilityNote(scope: ClientSmsScope): string | null {
  if (!scope || typeof scope !== "object") return null;
  const purposes = [];
  if (scope.confirmations) purposes.push("booking confirmations");
  if (scope.reminder_24h) purposes.push("24-hour reminders");
  if (scope.reminder_2h) purposes.push("2-hour reminders");
  if (!purposes.length) return null;
  const list = new Intl.ListFormat("en").format(purposes);
  return `This studio currently offers only ${list} by text. Changes, cancellations and waitlist texts aren’t included.`;
}

export function clientAppointmentText(text: SmsConsentText, scope: ClientSmsScope): SmsConsentText | null {
  if (scope === "ordinary") return text;
  const availability = availabilityNote(scope);
  if (!availability || text.version !== APPOINTMENT_SMS_CONSENT_VERSION) return null;
  return { ...text, availability };
}

export function bookingSmsOffer(wording: SmsWordingShown, scope: ClientSmsScope) {
  const text = clientAppointmentText(wording.consent, scope);
  return {
    consent: text ?? wording.consent,
    offered: wording.offered && text !== null,
    waitlistLines: scope === "ordinary" ? wording.waitlistLines : null,
  };
}

export function matchingScopedText(scope: ClientSmsScope, shown: unknown, studioName: string) {
  const text = clientAppointmentText(appointmentSmsConsentText(studioName), scope);
  return text?.availability && smsConsentShown(text) === shown ? text : null;
}

export async function smsAvailabilityStillCurrent(admin: SupabaseClient, studioId: string, text: SmsConsentText) {
  const scope = await readClientAvailability(admin, studioId);
  if (scope === "ordinary") return !text.availability;
  return !!text.availability && availabilityNote(scope) === text.availability;
}
