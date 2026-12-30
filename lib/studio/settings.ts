import type { SupabaseClient } from "@supabase/supabase-js";

export type StudioSettingKind =
  | "preference"
  | "rollout"
  | "retired";

export type StudioSettingDef = {
  readonly default: boolean;
  readonly kind: StudioSettingKind;
  readonly readAt: "send-time" | "render" | "action";
};

export const STUDIO_SETTINGS = {
  send_confirmation_emails: { default: true, kind: "preference", readAt: "send-time" },
  send_24h_reminders: { default: true, kind: "preference", readAt: "send-time" },
  send_2h_reminders: { default: true, kind: "preference", readAt: "send-time" },
  send_intake_reminders: { default: true, kind: "preference", readAt: "send-time" },
  notify_practitioner_on_new_booking: { default: true, kind: "preference", readAt: "send-time" },
  auto_mark_no_shows: { default: true, kind: "preference", readAt: "send-time" },
  send_no_show_followup: { default: false, kind: "preference", readAt: "send-time" },
  appointment_edit_notice_enabled: { default: false, kind: "rollout", readAt: "send-time" },
  show_treatment_time_to_clients: { default: false, kind: "preference", readAt: "render" },
  send_confirmation_sms: { default: false, kind: "preference", readAt: "send-time" },
  send_24h_sms_reminders: { default: false, kind: "preference", readAt: "send-time" },
  send_2h_sms_reminders: { default: false, kind: "preference", readAt: "send-time" },
  send_waitlist_invitation_sms: { default: false, kind: "preference", readAt: "send-time" },
  send_card_declined_email: { default: false, kind: "rollout", readAt: "send-time" },
  confirmation_email_fallback: { default: false, kind: "preference", readAt: "send-time" },
  reminder_24h_email_fallback: { default: false, kind: "preference", readAt: "send-time" },
  reminder_2h_email_fallback: { default: false, kind: "preference", readAt: "send-time" },
  send_waitlist_invitation_reminder_email: { default: false, kind: "preference", readAt: "send-time" },
  send_waitlist_withdrawn_email: { default: false, kind: "preference", readAt: "send-time" },
  client_cancellation_enabled: { default: true, kind: "preference", readAt: "action" },
  client_reschedule_enabled: { default: true, kind: "preference", readAt: "action" },
  practitioner_capacity_enabled: { default: false, kind: "preference", readAt: "action" },
  practitioner_capacity_booking_enabled: { default: false, kind: "rollout", readAt: "action" },
  booking_steps_v6_enabled: { default: false, kind: "rollout", readAt: "action" },
  public_practitioner_choice_enabled: { default: false, kind: "preference", readAt: "action" },
  practitioner_hours_enabled: { default: false, kind: "preference", readAt: "action" },
  separate_chart_per_treatment: { default: false, kind: "preference", readAt: "action" },
  late_cancel_fee_enabled: { default: false, kind: "preference", readAt: "action" },
  no_show_fee_enabled: { default: false, kind: "preference", readAt: "action" },
  google_calendar_connection_enabled: { default: false, kind: "preference", readAt: "action" },
  google_calendar_outbound_sync_enabled: { default: false, kind: "preference", readAt: "send-time" },
  google_calendar_inbound_busy_enabled: { default: false, kind: "preference", readAt: "action" },
  google_calendar_two_way_updates_enabled: { default: false, kind: "rollout", readAt: "action" },
  onboarding_v2_enabled: { default: false, kind: "rollout", readAt: "render" },
  clinical_finalization_enabled: { default: false, kind: "retired", readAt: "action" },
  clinical_corrections_enabled: { default: false, kind: "retired", readAt: "action" },
} as const satisfies Record<string, StudioSettingDef>;

export type StudioSettingKey = keyof typeof STUDIO_SETTINGS;

export const NOT_A_SETTING: ReadonlyArray<string> = [];

export function isStudioSettingKey(key: string): key is StudioSettingKey {
  return Object.prototype.hasOwnProperty.call(STUDIO_SETTINGS, key);
}

export function resolveStudioSetting(
  row: Partial<Record<StudioSettingKey, boolean | null>>,
  key: StudioSettingKey,
): boolean {
  const v = row[key];
  return typeof v === "boolean" ? v : STUDIO_SETTINGS[key].default;
}

export async function readStudioSettings<K extends StudioSettingKey>(
  supabase: SupabaseClient,
  studioId: string,
  keys: ReadonlyArray<K>,
): Promise<Record<K, boolean> | null> {
  const { data, error } = await supabase
    .from("studios")
    .select(keys.join(","))
    .eq("id", studioId)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as unknown as Partial<Record<K, boolean | null>>;
  const out = {} as Record<K, boolean>;
  for (const k of keys) out[k] = resolveStudioSetting(row, k);
  return out;
}
