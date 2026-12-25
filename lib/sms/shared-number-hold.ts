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
import { normalizePhoneForSms } from "./phone";
import { readStoredSenderAccount } from "./sender-account-read";
import { readSharedTexting, type SharedTexting } from "./shared-texting";
import { rpcAcrossStackSignatures } from "./stack-objects";
import { resolveStudioSmsName } from "./studio-display-name";
import { sharedSenderPermission } from "./studio-allowlist";

export const SHARED_NUMBER_HOLD_ENV = "HONE_SMS_SHARED_NUMBER_HOLD_UNTIL";

type Env = Record<string, string | undefined>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Constraint: temporary. Once the day has passed, delete this file and its calls.
export function sharedNumberHoldDay(env: Env = process.env): string | null {
  const raw = env[SHARED_NUMBER_HOLD_ENV]?.trim() ?? "";
  if (!DAY.test(raw)) return null;
  const at = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === raw ? raw : null;
}

// Security: no day, or an unreadable one, keeps the hold on. The day starts at midnight Pacific.
export function sharedNumberHoldOn(env: Env = process.env, now: Date = new Date()): boolean {
  const day = sharedNumberHoldDay(env);
  return day === null || now.getTime() < Date.parse(`${day}T08:00:00Z`);
}

export type StopRecord = { sender: string | null; idSuffix: "" | "shared" };

// Security: a STOP to the shared number names no sender, so it blocks every number and START can't lift it.
export function stopRecords(sender: string | null, env: Env = process.env, now: Date = new Date()): ReadonlyArray<StopRecord> {
  if (!sharedNumberHoldOn(env, now)) return [{ sender, idSuffix: "" }];
  if (isOrMayBeShared(sender, env)) return [{ sender: null, idSuffix: "" }];
  // Constraint: the message's own id goes last, so any failure leaves it unrecorded and its rows held.
  return [
    { sender: currentSmsSender(env), idSuffix: "shared" },
    { sender, idSuffix: "" },
  ];
}

export function startHasNoEffectYet(sender: string | null, env: Env = process.env, now: Date = new Date()): boolean {
  return sharedNumberHoldOn(env, now) && isOrMayBeShared(sender, env);
}

function isOrMayBeShared(sender: string | null, env: Env): boolean {
  const shared = currentSmsSender(env);
  const to = normalizePhoneForSms(sender);
  return shared === null || to === null || to === shared;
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

// offered: false when the studio can't send texts, so its pages must not ask for consent to them.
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
      "Hone's shared number is an exception for now. A STOP sent to it stops texts from every studio that uses Hone. START cannot " +
      "undo it, and neither can agreeing to texts again: that person gets email instead, if the studio has an email address for them. A STOP sent to a studio's own number also stops texts from the shared number."
    );
  }
  return (
    `Hone's shared number is an exception until ${dayInWords(day)}. A STOP sent to it before that day stops texts from every studio ` +
    "that uses Hone. START cannot undo it, and neither can agreeing to texts again: that person gets email instead, if the studio has an email address for them. A STOP sent to a studio's own number before that day also stops texts from the shared number."
  );
}

export function sharedNumberStartException(env: Env = process.env): string {
  const day = sharedNumberHoldDay(env);
  if (day === null) return "For now, a START sent to it has no effect and Hone does not answer it.";
  const from = dayInWords(day);
  return (
    `Before ${from}, a START sent to it has no effect and Hone does not answer it. From ${from}, a STOP sent to it stops texts from that ` +
    "number, for every studio that uses it, and a START to it turns that number's texts back on. A START never undoes a STOP that was " +
    `sent to this number before ${from}.`
  );
}