import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  APPOINTMENT_SMS_CONSENT_VERSION_V2,
  APPOINTMENT_SMS_FREQUENCY,
  APPOINTMENT_SMS_TERMS_PATH,
  WAITLIST_SMS_FREQUENCY,
  WAITLIST_SMS_NOTICE_LINES,
  appointmentSmsConsentText,
  smsConsentShown,
  type SmsConsentText,
} from "./appointment-sms-copy";
import { currentSmsSender } from "./consent-ledger";
import { sharedNumberHoldDay, sharedNumberHoldOn } from "./shared-number-day";
import { normalizePhoneForSms } from "./phone";
import { readStoredSenderAccount } from "./sender-account-read";
import { readSharedTexting, type SharedTexting } from "./shared-texting";
import { rpcAcrossStackSignatures } from "./stack-objects";
import { resolveStudioSmsName } from "./studio-display-name";
import { sharedSenderPermission } from "./studio-allowlist";

type Env = Record<string, string | undefined>;

// Security: if the shared number is unknown, a STOP names none, so it blocks all and no START lifts it.
export function stopSender(sender: string | null, env: Env = process.env, now: Date = new Date()): string | null {
  return sharedNumberHoldOn(env, now) && mayBeShared(sender, env) ? null : sender;
}

// Constraint: the shared number answers only a START that brought something back (owner, 25 Dec).
export function sharedNumberStaysSilent(sender: string | null, env: Env = process.env, now: Date = new Date()): boolean {
  return sharedNumberHoldOn(env, now) && (mayBeShared(sender, env) || normalizePhoneForSms(sender) === currentSmsSender(env));
}

function mayBeShared(sender: string | null, env: Env): boolean {
  return currentSmsSender(env) === null || normalizePhoneForSms(sender) === null;
}

export function heldConsentText(studioName: string): SmsConsentText {
  return {
    version: APPOINTMENT_SMS_CONSENT_VERSION_V2,
    label: `Text me appointment confirmations and reminders from Hone on behalf of ${studioName.trim() || "your clinic"}.`,
    lines: [
      `Appointment confirmations and reminders only. Messages: ${APPOINTMENT_SMS_FREQUENCY}.`,
      "Msg & data rates may apply. Reply HELP for help, STOP to opt out.",
      "Consent isn't a condition of booking. Email will still be used for appointment messages.",
    ],
    terms: { href: APPOINTMENT_SMS_TERMS_PATH, label: "Terms" },
  };
}

export const HELD_WAITLIST_SMS_NOTICE_LINES: ReadonlyArray<string> = [
  `Texts come from Hone on behalf of the studio you are joining, about this waitlist only: ${WAITLIST_SMS_FREQUENCY}.`,
  "Msg & data rates may apply. Reply HELP for help, STOP to opt out. This applies to this studio's waitlist only.",
  "Consent isn't a condition of joining. If you say No, we email you instead and your place is the same.",
];

// Constraint: offered is false when the studio can't text, so its pages must not ask for consent.
export type SmsWordingShown = { consent: SmsConsentText; waitlistLines: ReadonlyArray<string>; held: boolean; offered: boolean };

export async function smsWordingShown(
  admin: SupabaseClient,
  studioId: string,
  smsName: string | Promise<string>,
  env: Env = process.env,
  now: Date = new Date(),
): Promise<SmsWordingShown> {
  const [uses, name] = await Promise.all([olderAccountUse(admin, studioId, env), smsName]);
  const { offered } = uses;
  const held = uses.sharedNumber && sharedNumberHoldOn(env, now);
  // Constraint: on the older account clients go on reading today's words, also after the day (owner, 25 Dec).
  return uses.olderAccount
    ? { consent: heldConsentText(name), waitlistLines: HELD_WAITLIST_SMS_NOTICE_LINES, held, offered }
    : { consent: appointmentSmsConsentText(name), waitlistLines: WAITLIST_SMS_NOTICE_LINES, held, offered };
}

// Constraint: null means the older account, whose pages stay as they were (owner, 25 Dec).
export async function studioTextingName(admin: SupabaseClient, studio: { id: string; name?: string | null } | null, env: Env = process.env): Promise<string | null> {
  if (!studio || (await olderAccountUse(admin, studio.id, env)).olderAccount) return null;
  return resolveStudioSmsName(admin, studio);
}

// Constraint: an unreadable answer counts as the older account, so its clients never see the new words.
async function olderAccountUse(admin: SupabaseClient, studioId: string, env: Env): Promise<{ sharedNumber: boolean; olderAccount: boolean; offered: boolean }> {
  const [own, shared, stored] = await Promise.all([
    rpcAcrossStackSignatures(admin, "resolve_approved_studio_sms_sender", [{ p_studio_id: studioId }]),
    readSharedTexting(admin, studioId),
    readStoredSenderAccount(admin, { studioId }),
  ]);
  const approved = own.ok && Array.isArray(own.data) && own.data.length === 1;
  const sharedNumber = (!own.ok && own.notApplied) || (!approved && mayUseSharedNumber(studioId, shared, env));
  const onHone = stored.state === "stored" && stored.account?.owner === "hone";
  const noNumber = !approved && (stored.state === "no_sender" || stored.state === "not_applied");
  // Constraint: an answer that can't be read keeps the box, so a studio that texts today never loses it.
  const unread = (!own.ok && !own.notApplied) || shared.state === "unreadable";
  const offered = approved || unread || shared.state === "on" || ["allowed", "malformed"].includes(sharedSenderPermission(studioId, env));
  return { sharedNumber, olderAccount: sharedNumber || !(onHone || noNumber), offered };
}

function mayUseSharedNumber(studioId: string, shared: SharedTexting, env: Env): boolean {
  const listed = sharedSenderPermission(studioId, env);
  return listed === "allowed" || listed === "malformed" || shared.byItself || shared.state === "unreadable";
}

// Security: the saved words are the ones the page showed, even if the day passed or the number changed since.
export function smsConsentTextSeen(shown: unknown, studioName: string): SmsConsentText | null {
  return [appointmentSmsConsentText(studioName), heldConsentText(studioName)].find((t) => smsConsentShown(t) === shown) ?? null;
}

const dayInWords = (day: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

export const SHARED_NUMBER_WORDING_NOTE = "A studio on Hone's shared number:";
export const SHARED_NUMBER_VERSION_NOTE = `Hone's shared number keeps ${APPOINTMENT_SMS_CONSENT_VERSION_V2}.`;

export function sharedNumberStopException(env: Env = process.env): string {
  const day = sharedNumberHoldDay(env);
  if (day === null) {
    return (
      "Hone's shared number is an exception for now. A STOP sent to it stops texts from every studio that uses Hone, and a START sent to it turns them back on. " +
      "A STOP from the time when START did not work there yet stays: START cannot undo it, and neither can agreeing to texts again: that person gets email instead, if the studio has an email address for them. " +
      "A STOP sent to a studio's own number also stops texts from the shared number. A START to that studio's number undoes both."
    );
  }
  return (
    `Hone's shared number is an exception until ${dayInWords(day)}. A STOP sent to it before that day stops texts from every studio ` +
    "that uses Hone, and a START sent to it turns them back on. A STOP from the time when START did not work there yet stays: START cannot undo it, and neither can agreeing to texts again: that person gets email instead, if the studio has an email address for them. A STOP sent to a studio's own number before that day also stops texts from the shared number."
  );
}

export function sharedNumberStartException(env: Env = process.env): string {
  const day = sharedNumberHoldDay(env);
  if (day === null) return "Hone answers a START sent to it only when that START undoes a STOP.";
  const from = dayInWords(day);
  return (
    `Before ${from}, Hone answers a START sent to it only when that START undoes a STOP. From ${from}, a STOP sent to it stops texts from ` +
    "that number, for every studio that uses it, and a START to it turns that number's texts back on."
  );
}
