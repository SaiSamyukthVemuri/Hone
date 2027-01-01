import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizePhoneForSms } from "./phone";


export const SMS_DISPLAY_NAME_MAX = 30;
export const HELP_CONTACT_MAX = 254;

const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

type Parsed = { ok: true; value: string } | { ok: false };

export function parseHelpContact(raw: string): Parsed {
  if (typeof raw !== "string" || CONTROL.test(raw)) return { ok: false };
  const v = raw.trim();
  if (!v || v.length > HELP_CONTACT_MAX) return { ok: false };
  if (v.includes("@")) return EMAIL.test(v) ? { ok: true, value: v.toLowerCase() } : { ok: false };
  if (!/^[+0-9 ().-]+$/.test(v)) return { ok: false };
  const e164 = normalizePhoneForSms(v);
  return e164 ? { ok: true, value: e164 } : { ok: false };
}

export function parseSmsDisplayName(raw: string): Parsed {
  if (typeof raw !== "string" || CONTROL.test(raw)) return { ok: false };
  const v = raw.trim();
  return v.length >= 1 && v.length <= SMS_DISPLAY_NAME_MAX ? { ok: true, value: v } : { ok: false };
}

export type StudioSmsIdentity = { displayName: string; helpContact: string };

export async function listStudioSmsIdentities(admin: SupabaseClient, limit: number): Promise<({ studioId: string } & StudioSmsIdentity)[] | null> {
  const { data, error } = await admin
    .from("studio_sms_identities")
    .select("studio_id, sms_display_name, sms_help_contact")
    .order("sms_help_contact_confirmed_at", { ascending: false })
    .limit(limit);
  if (error || !Array.isArray(data)) return null;
  const rows = data as { studio_id: string; sms_display_name: string; sms_help_contact: string }[];
  return rows.map((row) => ({ studioId: row.studio_id, displayName: row.sms_display_name, helpContact: row.sms_help_contact }));
}

export async function lookupStudioSmsIdentity(admin: SupabaseClient, studioId: string): Promise<{ ok: true; identity: StudioSmsIdentity | null } | { ok: false }> {
  try {
    const { data, error } = await admin
      .from("studio_sms_identities")
      .select("sms_display_name, sms_help_contact")
      .eq("studio_id", studioId)
      .maybeSingle();
    if (error !== null) return { ok: false };
    if (data === null) return { ok: true, identity: null };
    const row = data as { sms_display_name?: unknown; sms_help_contact?: unknown };
    if (typeof row.sms_display_name !== "string" || typeof row.sms_help_contact !== "string") return { ok: false };
    return { ok: true, identity: { displayName: row.sms_display_name, helpContact: row.sms_help_contact } };
  } catch {
    return { ok: false };
  }
}

export async function readStudioSmsIdentity(admin: SupabaseClient, studioId: string): Promise<StudioSmsIdentity | null> {
  const result = await lookupStudioSmsIdentity(admin, studioId);
  return result.ok ? result.identity : null;
}
