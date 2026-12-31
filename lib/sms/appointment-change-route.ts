import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { safeNameInText } from "./name-in-text";
import { isSmsDestinationInScope, normalizePhoneForSms } from "./phone";
import { ledgerPhoneArgs } from "./phone-hash";
import { lookupPhoneWideSuppression } from "./phone-suppression-lookup";
import { resolveStudioSmsSender, smsDestinationScope, type StudioSenderResolution } from "./studio-sender";
import { resolveSenderWithinLimits } from "./texting-limits";

type Sender = Extract<StudioSenderResolution, { ok: true }>;
export type ChangeRoute = { sender: Sender; tag: string; name: string };

export const validDigest = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

export function changePhoneArgs(phone: string | null) {
  const number = normalizePhoneForSms(phone);
  if (!number) return null;
  const keys = ledgerPhoneArgs(number);
  if (!keys.ok || !keys.args.p_phone_hashes.length) return null;
  return { p_phone: number, p_phone_hashes: keys.args.p_phone_hashes, p_key_ids: keys.args.p_key_ids };
}

export async function changeRoute(
  admin: SupabaseClient, studioId: string, phone: string, preflight = false,
): Promise<ChangeRoute | null> {
  const sender = await (preflight ? resolveSenderWithinLimits : resolveStudioSmsSender)(admin, studioId);
  if (!sender.ok || !isSmsDestinationInScope(phone, smsDestinationScope(sender))) return null;
  const identity = await admin.from("studio_sms_identities").select("sms_display_name").eq("studio_id", studioId).maybeSingle();
  if (identity.error !== null) return null;
  const source = identity.data === null
    ? await admin.from("studios").select("name").eq("id", studioId).maybeSingle()
    : { data: { name: identity.data.sms_display_name }, error: null };
  if (source.error !== null || typeof source.data?.name !== "string") return null;
  const name = safeNameInText(source.data.name);
  if (!name) return null;
  const account = sender.account;
  const tag = createHash("sha256").update(JSON.stringify([
    "appointment_changes_v1", studioId, sender.source, account.owner,
    account.owner === "hone" ? account.accountSid : account.countedStudio ?? null,
    sender.senderE164, sender.messagingServiceSid, name,
  ])).digest("hex");
  return { sender, tag, name };
}

export async function changePhoneClear(admin: SupabaseClient, phone: string, { sender }: ChangeRoute) {
  const read = await lookupPhoneWideSuppression(admin, phone, {
    scope: "appointment", sender: sender.senderE164, account: sender.account,
  });
  return read.ok && read.suppressed === false;
}
