import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveHelpReplyStudio } from "./help-reply-studio";
import { normalizePhoneForSms } from "./phone";
import { lookupPhoneWideSuppression } from "./phone-suppression-lookup";
import { resolveStudioSmsSender } from "./studio-sender";
import { waitlistTextChoiceReader } from "./waitlist-reconsent-store";
import { readStudioSettings } from "@/lib/studio/settings";
import { rememberTextChoice } from "@/lib/waitlist/delivery/text-choice";
import { waitlistSmsEligibilitySkip } from "@/lib/waitlist/prospect-sms-consent";

export type WaitlistStartRead =
  | { ok: true; resumed: boolean; emailOnly: boolean; studioName: string | null }
  | { ok: false };

type Entry = { id: string; sms_consent_at: string | null; sms_opted_out_at: string | null; sms_consent_text_version: string | null };

const PAGE_SIZE = 1000;
const NOTHING: WaitlistStartRead = { ok: true, resumed: false, emailOnly: false, studioName: null };

async function readWordedEntries(admin: SupabaseClient, studioId: string, phone: string): Promise<Entry[] | null> {
  const entries: Entry[] = [];
  let after: string | null = null;
  for (;;) {
    let query = admin
      .from("new_client_waitlist_entries")
      .select("id, sms_consent_at, sms_opted_out_at, sms_consent_text_version")
      .eq("studio_id", studioId)
      .eq("phone", phone)
      .not("status", "in", "(removed,converted)");
    if (after !== null) query = query.gt("id", after);
    const { data, error } = await query.order("id", { ascending: true }).limit(PAGE_SIZE);
    if (error || !Array.isArray(data)) return null;
    if (data.length === 0) return entries;
    for (const entry of data as Entry[]) {
      if (typeof entry.id !== "string") return null;
      if (typeof entry.sms_consent_text_version === "string" && waitlistSmsEligibilitySkip(entry) === null) entries.push(entry);
    }
    const last = data[data.length - 1].id;
    if (after !== null && last <= after) return null;
    after = last;
  }
}

export async function readWaitlistStartOutcome(admin: SupabaseClient, phone: string, sender: string): Promise<WaitlistStartRead> {
  const e164 = normalizePhoneForSms(phone);
  const to = normalizePhoneForSms(sender);
  if (!e164 || !to) return NOTHING;
  try {
    const { data, error } = await admin.rpc("waitlist_start_reply_entries", { p_sender: to, p_phone: e164 });
    if (error || !Array.isArray(data)) return { ok: false };
    // Security: keep the canonical phone lookup in 0428; only enrich exact values returned for the replying phone.
    const matches = data.filter((r): r is { studio_id: string; phone: string } =>
      typeof r.studio_id === "string" && typeof r.phone === "string" && normalizePhoneForSms(r.phone) === e164,
    );
    if (matches.length === 0) return NOTHING;
    const studioId = matches[0].studio_id;
    if (matches.some((row) => row.studio_id !== studioId)) return { ok: false };
    const sender = await resolveStudioSmsSender(admin, studioId);
    if (!sender.ok) return sender.reason === "read_failed" ? { ok: false } : NOTHING;
    if (sender.senderE164 !== to) return NOTHING;

    const entryReads = await Promise.all([...new Set(matches.map((row) => row.phone))]
      .map((phone) => readWordedEntries(admin, studioId, phone)));
    if (entryReads.some((entries) => entries === null)) return { ok: false };
    const entries = entryReads.flatMap((rows) => rows ?? []);
    if (entries.length === 0) return NOTHING;

    const stop = await lookupPhoneWideSuppression(admin, e164, { scope: "waitlist_send", sender: to });
    if (!stop.ok) return { ok: false };
    if (stop.suppressed) return NOTHING;
    const settings = await readStudioSettings(admin, studioId, ["send_waitlist_invitation_sms"]);
    if (!settings) return { ok: false };
    let resumed = false;
    let emailOnly = true;
    for (const entry of entries) {
      const choice = rememberTextChoice(waitlistTextChoiceReader(admin, { studioId, entryId: entry.id }));
      const stored = await choice.read();
      if (!stored.ok) return { ok: false };
      if (stored.emailOnly) continue;
      emailOnly = false;
      if (settings.send_waitlist_invitation_sms && !choice.senderSkip(to)) resumed = true;
    }
    if (!resumed && !emailOnly) return NOTHING;
    const studio = await resolveHelpReplyStudio(admin, to);
    if (!studio) return { ok: false };
    return { ok: true, resumed, emailOnly, studioName: studio.studioName };
  } catch {
    return { ok: false };
  }
}
