import { normalizePhoneForSms } from "@/lib/sms/phone";
export const TEST_STUDIO_SENDER = { messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: "+16475550111" } as const;
export function permissionRpc(fn: string, args?: Record<string, unknown>): { data: unknown; error: null } | undefined {
  if (fn === "sms_client_consent_version") {
    const scoped = Boolean(args?.p_client_id) !== Boolean(args?.p_appointment_id);
    return { data: scoped && args?.p_studio_id && args.p_phone ? "appointment_sms_consent_v2" : "", error: null };
  }
  if (fn === "sms_send_permission_facts") {
    const phone = normalizePhoneForSms(typeof args?.p_phone === "string" ? args.p_phone : null);
    return {
      data: {
        phone,
        purposes: args?.p_studio_id ? ["appointment_confirmations", "appointment_reminders"] : [],
        unworded_consent: false,
        keywords: [],
        shared_stop_accounts: args?.p_studio_id || args?.p_row_stop_at ? null : [],
      },
      error: null,
    };
  }
  if (fn === "studio_sms_pause_state") return { data: { paused: false }, error: null };
  if (fn === "resolve_approved_studio_sms_sender") return { data: [TEST_STUDIO_SENDER], error: null };
  if (fn === "waitlist_sms_reconsent_entry") {
    const entryId = typeof args?.p_entry_id === "string" ? args.p_entry_id : "entry-of-invitation";
    return { data: [{ entry_id: entryId, phone: "+16045550199", sms_consent: true }], error: null };
  }
  if (fn === "waitlist_sms_reconsent_state") return { data: { paused: false, nonce_used: false, email_only: false }, error: null };
  if (fn === "waitlist_sms_texts_agreement_sender") return { data: null, error: null };
  if (fn === "record_sms_keyword") return { data: args?.p_kind === "stop" ? "recorded" : "noop", error: null };
  if (fn === "record_sms_provider_stop") return { data: "recorded", error: null };
  if (fn === "record_sms_consent") return { data: Array.isArray(args?.p_purposes) ? args.p_purposes.length : 0, error: null };
  return undefined;
}
type KeywordRow = { sender: string | null; last_stop_at: string | null; last_start_at: string | null };
export function withRowStampFacts<K extends KeywordRow>(keywords: ReadonlyArray<K>, rowStopAt: unknown) {
  const stamp = typeof rowStopAt === "string" ? new Date(rowStopAt).toISOString() : null;
  return keywords.map((k) => ({
    ...k,
    start_after_row_stamp: stamp !== null && k.last_start_at !== null && Date.parse(k.last_start_at) > Date.parse(stamp),
    stop_wrote_row_stamp: stamp !== null && k.last_stop_at !== null && new Date(k.last_stop_at).toISOString() === stamp,
  }));
}
