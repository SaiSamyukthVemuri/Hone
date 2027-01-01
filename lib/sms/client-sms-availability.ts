import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readClientSmsScope, type ClientSmsScope } from "@/lib/sms/client-sms-scope";
import {
  APPOINTMENT_SMS_CONSENT_VERSION,
  APPOINTMENT_SMS_CONSENT_VERSION_V2,
  APPOINTMENT_SMS_CONSENT_DISCLOSURE,
  appointmentSmsConsentText,
  pilotConsentMask,
  smsConsentShown,
  smsConsentWording,
  type SmsConsentText,
} from "./appointment-sms-copy";
import { SMS_CONSENT_PURPOSES, type SmsConsentPurpose } from "./consent-ledger";
import { parseSmsDisplayName, readStudioSmsIdentity } from "./sms-identity";
import type { SmsWordingShown } from "./shared-number-hold";

export async function readClientAvailability(admin: SupabaseClient, studioId: string): Promise<ClientSmsScope> {
  try {
    return await readClientSmsScope(admin, studioId);
  } catch {
    return "closed";
  }
}

function scopeMask(scope: ClientSmsScope): number {
  if (!scope || typeof scope !== "object") return 0;
  return (scope.confirmations === true ? 1 : 0) | (scope.reminder_24h === true ? 2 : 0) | (scope.reminder_2h === true ? 4 : 0);
}

function purposeList(mask: number) {
  const purposes = [];
  if (mask & 1) purposes.push("booking confirmations");
  if (mask & 2) purposes.push("24-hour reminders");
  if (mask & 4) purposes.push("2-hour reminders");
  return purposes.length === 3 ? `${purposes[0]}, ${purposes[1]}, and ${purposes[2]}` : purposes.join(" and ");
}

function notice(list: string) {
  return `This studio currently offers only ${list} by text. Changes, cancellations and waitlist texts aren’t included.`;
}

export function availabilityNote(scope: ClientSmsScope): string | null {
  const list = purposeList(scopeMask(scope));
  return list ? notice(list) : null;
}

function ordinaryVersion(version: string) {
  return version === APPOINTMENT_SMS_CONSENT_VERSION || version === APPOINTMENT_SMS_CONSENT_VERSION_V2;
}

export function consentPurposes(version: string): readonly SmsConsentPurpose[] {
  if (ordinaryVersion(version)) return SMS_CONSENT_PURPOSES;
  const mask = pilotConsentMask(version);
  if (!mask) return [];
  const purposes: SmsConsentPurpose[] = [];
  if (mask & 1) purposes.push("appointment_confirmations");
  if (mask & 6) purposes.push("appointment_reminders");
  return purposes;
}

const pilotPrefix = (list: string) => `I agree to receive only ${list} by text from `;
const pilotSuffix = " through Hone.";

function validPilotName(studioName: string | null): studioName is string {
  if (!studioName || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(studioName)) return false;
  const name = parseSmsDisplayName(studioName);
  return name.ok && name.value === studioName;
}

export async function confirmedPilotName(admin: SupabaseClient, studioId: string): Promise<string | null> {
  const name = (await readStudioSmsIdentity(admin, studioId))?.displayName ?? null;
  return validPilotName(name) ? name : null;
}

function pilotText(mask: number, studioName: string | null): SmsConsentText | null {
  if (!mask || !validPilotName(studioName)) return null;
  const list = purposeList(mask);
  return {
    version: `appointment_sms_pilot_v1_${mask}`,
    availability: notice(list),
    label: pilotPrefix(list) + studioName + pilotSuffix,
    lines: APPOINTMENT_SMS_CONSENT_DISCLOSURE.slice(0, 2),
    terms: appointmentSmsConsentText(studioName).terms,
  };
}

export function matchesPilotReceipt(version: string, wording: string): boolean {
  const mask = pilotConsentMask(version);
  if (!mask) return false;
  const label = wording.split("\n", 2)[1];
  if (!label) return false;
  const name = label.slice(pilotPrefix(purposeList(mask)).length, -pilotSuffix.length);
  const expected = pilotText(mask, name);
  return !!expected && wording === smsConsentWording(expected);
}

export function clientAppointmentText(text: SmsConsentText, scope: ClientSmsScope, studioName: string | null): SmsConsentText | null {
  if (scope === "ordinary") return ordinaryVersion(text.version) && !text.availability ? text : null;
  if (text.version !== APPOINTMENT_SMS_CONSENT_VERSION || !studioName) return null;
  const pilot = pilotText(scopeMask(scope), studioName);
  if (!pilot || text.label !== appointmentSmsConsentText(studioName).label) return null;
  return pilot;
}

export function bookingSmsOffer(wording: SmsWordingShown, scope: ClientSmsScope, studioName: string | null) {
  const text = clientAppointmentText(wording.consent, scope, studioName);
  return {
    consent: text ?? wording.consent,
    offered: wording.offered && text !== null,
    waitlistLines: scope === "ordinary" ? wording.waitlistLines : null,
  };
}

export async function readBookingSmsOffer(admin: SupabaseClient, studioId: string, wording: SmsWordingShown, scope: ClientSmsScope) {
  const name = typeof scope === "object" ? await confirmedPilotName(admin, studioId) : null;
  return bookingSmsOffer(wording, scope, name);
}

export function matchingScopedText(scope: ClientSmsScope, shown: unknown, studioName: string | null) {
  const text = pilotText(scopeMask(scope), studioName);
  return text?.availability && smsConsentShown(text) === shown ? text : null;
}

export async function smsAvailabilityStillCurrent(admin: SupabaseClient, studioId: string, text: SmsConsentText) {
  const scope = await readClientAvailability(admin, studioId);
  if (scope === "ordinary") return ordinaryVersion(text.version) && !text.availability;
  if (scope === "closed" || pilotConsentMask(text.version) !== scopeMask(scope)) return false;
  return matchingScopedText(scope, smsConsentShown(text), await confirmedPilotName(admin, studioId)) !== null;
}
