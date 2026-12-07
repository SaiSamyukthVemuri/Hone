import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveHelpReplyStudio } from "./help-reply-studio";
import { normalizePhoneForSms } from "./phone";
import { lookupPhoneWideSuppression } from "./phone-suppression-lookup";
import { studioMaySendSms } from "./studio-allowlist";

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
    const stop = await lookupPhoneWideSuppression(admin, e164, { sender: to });
    if (!stop.ok) return { ok: false };
    if (stop.suppressed) return NOTHING;
    const resumed = agreed.some((r) => r.email_only !== true);
    const studio = await resolveHelpReplyStudio(admin, to);
    if (!studio) return { ok: false };
    return { ok: true, resumed, emailOnly: !resumed, studioName: studio.studioName };
  } catch {
    return { ok: false };
  }
}
