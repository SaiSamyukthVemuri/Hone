import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizePhoneForSms } from "./phone";

// HON-93 (Sam, 6 Dec, option A): what a studio's texts call it, and who a client reaches by replying HELP. The owner EXPLICITLY confirms
// both during sender setup; 0429 records who confirmed and when (studio_sms_identities, written only with the owner's consent record).
// Until a confirmed contact exists, HELP answers with Hone support. Nothing here defaults from another studio field.

export const SMS_DISPLAY_NAME_MAX = 30;
export const HELP_CONTACT_MAX = 254;

const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

type Parsed = { ok: true; value: string } | { ok: false };

/** An email address (lower-cased) or a phone number (E.164). Anything else is refused. */
export function parseHelpContact(raw: string): Parsed {
  if (typeof raw !== "string" || CONTROL.test(raw)) return { ok: false };
  const v = raw.trim();
  if (!v || v.length > HELP_CONTACT_MAX) return { ok: false };
  if (v.includes("@")) return EMAIL.test(v) ? { ok: true, value: v.toLowerCase() } : { ok: false };
  if (!/^[+0-9 ().-]+$/.test(v)) return { ok: false };
  const e164 = normalizePhoneForSms(v);
  return e164 ? { ok: true, value: e164 } : { ok: false };
}

/** The short name texts carry: 1 to 30 printable characters, trimmed. */
export function parseSmsDisplayName(raw: string): Parsed {
  if (typeof raw !== "string" || CONTROL.test(raw)) return { ok: false };
  const v = raw.trim();
  return v.length >= 1 && v.length <= SMS_DISPLAY_NAME_MAX ? { ok: true, value: v } : { ok: false };
}

export type StudioSmsIdentity = { displayName: string; helpContact: string };

/**
 * The studio's CONFIRMED texting identity, for the HELP reply and the sms-copy lane. Service role only (0429 grants SELECT to no other role).
 * Null when none has been confirmed or the read failed: the caller then uses Hone support, never another studio field.
 */
export async function readStudioSmsIdentity(admin: SupabaseClient, studioId: string): Promise<StudioSmsIdentity | null> {
  try {
    const { data, error } = await admin
      .from("studio_sms_identities")
      .select("sms_display_name, sms_help_contact")
      .eq("studio_id", studioId)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as { sms_display_name?: unknown; sms_help_contact?: unknown };
    if (typeof row.sms_display_name !== "string" || typeof row.sms_help_contact !== "string") return null;
    return { displayName: row.sms_display_name, helpContact: row.sms_help_contact };
  } catch {
    return null;
  }
}
