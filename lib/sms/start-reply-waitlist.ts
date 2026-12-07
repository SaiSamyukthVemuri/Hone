import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveHelpReplyStudio } from "./help-reply-studio";
import { normalizePhoneForSms } from "./phone";
import { lookupPhoneWideSuppression } from "./phone-suppression-lookup";
import { studioMaySendSms } from "./studio-allowlist";
import { resolveStudioSmsSender } from "./studio-sender";

export type WaitlistStartRead =
  | { ok: true; resumed: boolean; emailOnly: boolean; studioName: string | null }
  | { ok: false };

type Row = { studio_id: unknown; phone: unknown; texts_agreed: unknown; email_only: unknown };

const NOTHING: WaitlistStartRead = { ok: true, resumed: false, emailOnly: false, studioName: null };

export async function readWaitlistStartOutcome(admin: SupabaseClient, phone: string, sender: string): Promise<WaitlistStartRead> {
  const e164 = normalizePhoneForSms(phone);
  const to = normalizePhoneForSms(sender);
  if (!e164 || !to) return NOTHING;
  try {
    const { data, error } = await admin.rpc("waitlist_start_reply_entries", { p_sender: to });
    if (error || !Array.isArray(data)) return { ok: false };
    const agreed = (data as Row[]).filter(
      (r) =>
        typeof r.studio_id === "string" &&
        typeof r.phone === "string" &&
        normalizePhoneForSms(r.phone) === e164 &&
        r.texts_agreed === true &&
        studioMaySendSms(r.studio_id),
    );
    if (agreed.length === 0) return NOTHING;
    const sendsFromTo = new Map<string, boolean>();
    for (const studioId of new Set(agreed.map((r) => r.studio_id as string))) {
      const resolved = await resolveStudioSmsSender(admin, studioId);
      if (!resolved.ok && resolved.reason === "read_failed") return { ok: false };
      sendsFromTo.set(studioId, resolved.ok && resolved.senderE164 === to);
    }
    const sending = agreed.filter((r) => sendsFromTo.get(r.studio_id as string) === true);
    if (sending.length === 0) return NOTHING;
    const stop = await lookupPhoneWideSuppression(admin, e164, { sender: to });
    if (!stop.ok) return { ok: false };
    if (stop.suppressed) return NOTHING;
    const resumed = sending.some((r) => r.email_only !== true);
    const studio = await resolveHelpReplyStudio(admin, to);
    if (!studio) return { ok: false };
    return { ok: true, resumed, emailOnly: !resumed, studioName: studio.studioName };
  } catch {
    return { ok: false };
  }
}
