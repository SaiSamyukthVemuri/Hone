import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveHelpReplyStudio } from "./help-reply-studio";
import { isSmsDestinationInScope, normalizePhoneForSms } from "./phone";
import { lookupPhoneWideSuppression } from "./phone-suppression-lookup";
import { resolveStudioSmsSender, smsDestinationScope } from "./studio-sender";
import { waitlistTextChoiceReader } from "./waitlist-reconsent-store";
import { readStudioSettings } from "@/lib/studio/settings";
import { invitationEvidence } from "@/lib/waitlist/delivery/text-choice";
import { SMS_CONSENT_WORDING_BY_VERSION, waitlistSmsEligibilitySkip } from "@/lib/waitlist/prospect-sms-consent";

export type WaitlistStartRead =
  | { ok: true; resumed: boolean; emailOnly: boolean; studioName: string | null }
  | { ok: false };

type StartReplyRow = {
  studio_id: string;
  phone: string;
  entry_id: string;
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
  sms_consent_text_version: string | null;
};

const NOTHING: WaitlistStartRead = { ok: true, resumed: false, emailOnly: false, studioName: null };

export async function readWaitlistStartOutcome(admin: SupabaseClient, phone: string, sender: string): Promise<WaitlistStartRead> {
  const e164 = normalizePhoneForSms(phone);
  const to = normalizePhoneForSms(sender);
  if (!e164 || !to) return NOTHING;
  try {
    const { data, error } = await admin.rpc("waitlist_start_reply_entries", { p_sender: to, p_phone: e164 });
    if (error || !Array.isArray(data)) return { ok: false };
    // Security: keep the canonical phone lookup in 0428; only enrich exact values returned for the replying phone.
    const matches = data.filter((r): r is StartReplyRow =>
      typeof r.studio_id === "string" && typeof r.phone === "string" && typeof r.entry_id === "string" && normalizePhoneForSms(r.phone) === e164,
    );
    if (matches.length === 0) return NOTHING;
    const studioId = matches[0].studio_id;
    if (matches.some((row) => row.studio_id !== studioId)) return { ok: false };
    const sender = await resolveStudioSmsSender(admin, studioId);
    if (!sender.ok) return sender.reason === "read_failed" ? { ok: false } : NOTHING;
    if (sender.senderE164 !== to || !isSmsDestinationInScope(e164, smsDestinationScope(sender))) return NOTHING;

    const entries = matches
      .filter((row) => waitlistSmsEligibilitySkip(row) === null)
      .map((row) => ({
        id: row.entry_id,
        versioned: typeof row.sms_consent_text_version === "string" && Object.hasOwn(SMS_CONSENT_WORDING_BY_VERSION, row.sms_consent_text_version),
      }));
    if (entries.length === 0) return NOTHING;

    const stop = await lookupPhoneWideSuppression(admin, e164, { scope: "waitlist_send", sender: to, account: sender.account });
    if (!stop.ok) return { ok: false };
    if (stop.suppressed) return NOTHING;
    const settings = await readStudioSettings(admin, studioId, ["send_waitlist_invitation_sms"]);
    if (!settings) return { ok: false };
    let resumed = false;
    let emailOnly = false;
    let eligible = false;
    for (const entry of entries) {
      const read = waitlistTextChoiceReader(admin, { studioId, entryId: entry.id, expectedPhone: e164 });
      const proof = await invitationEvidence(read, { versioned: entry.versioned, phone: e164, afterStart: true });
      if (proof.skip === "suppression_check_failed") return { ok: false };
      if (proof.kind === "email_only") emailOnly = true;
      if (proof.skip) continue;
      eligible = true;
      if (settings.send_waitlist_invitation_sms && (proof.sender === undefined || proof.sender === to)) resumed = true;
    }
    if (eligible) emailOnly = false;
    if (!resumed && !emailOnly) return NOTHING;
    const studio = await resolveHelpReplyStudio(admin, to);
    if (!studio) return { ok: false };
    return { ok: true, resumed, emailOnly, studioName: studio.studioName };
  } catch {
    return { ok: false };
  }
}
