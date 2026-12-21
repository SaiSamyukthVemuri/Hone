import type { SupabaseClient } from "@supabase/supabase-js";
import type { ReminderScanCursor } from "@/lib/cron/reminder-scan-coordinator";
import type { DueStartRange } from "@/lib/sms/reminder-quiet-hours";
import { applySmsClientPrefilter } from "@/lib/cron/sms-reminder-eligibility";

export type SmsDueScope = { studioIds: string[]; ranges: DueStartRange[] };
export const SMS_DUE_FILTER_MAX_CHARS = 6_000;

export const PER_RUN_LIMIT = 50;
export const REMINDER_CANDIDATE_SELECT =
  "*, service:services(name, default_duration_minutes, pre_care_instructions), studio:studios(*), client:clients!inner(name, email, pending_email, phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source, archived_at), practitioner:practitioners!appointments_practitioner_same_studio_fk(display_name, email)";
export const REMINDER_FALLBACK_SELECT = REMINDER_CANDIDATE_SELECT.replace("studio:studios(*)", "studio:studios!inner(*)");
export const MAX_ATTEMPTS = 3;

export type SentColumn =
  | "reminder_24h_sent_at"
  | "reminder_2h_sent_at"
  | "sms_reminder_24h_sent_at"
  | "sms_reminder_2h_sent_at";
export type AttemptsColumn =
  | "reminder_24h_send_attempts"
  | "reminder_2h_send_attempts"
  | "sms_reminder_24h_send_attempts"
  | "sms_reminder_2h_send_attempts";

export function buildReminderCandidateQuery(
  admin: SupabaseClient,
  opts: {
    startIso: string;
    endIso: string;
    notSentColumn: SentColumn;
    attemptsColumn: AttemptsColumn;
    after: ReminderScanCursor | null;
    limit: number;
    signal: AbortSignal;
    dueScopes?: SmsDueScope[];
  },
) {
  let query = admin
    .from("appointments")
    .select(REMINDER_CANDIDATE_SELECT)
    .eq("status", "confirmed")
    .is("client.archived_at", null)
    .is(opts.notSentColumn, null)
    .lt(opts.attemptsColumn, MAX_ATTEMPTS)
    .gte("starts_at", opts.startIso)
    .lte("starts_at", opts.endIso)
    .order("starts_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(Math.min(PER_RUN_LIMIT, opts.limit))
    .abortSignal(opts.signal);
  if (opts.dueScopes) {
    query = applySmsClientPrefilter(query);
    query = query.or(scopedDueFilter(opts.dueScopes, opts.after) ?? "id.is.null");
  } else if (opts.after) {
    const time = JSON.stringify(opts.after.startsAt);
    const id = JSON.stringify(opts.after.id);
    query = query.or(`starts_at.gt.${time},and(starts_at.eq.${time},id.gt.${id})`);
  }
  return query;
}

export function scopedDueFilter(scopes: SmsDueScope[], after: ReminderScanCursor | null): string | null {
  const parts: string[] = [];
  for (const scope of scopes) {
    const ranges = dueRangeFilter(scope.ranges, after);
    if (ranges && scope.studioIds.length) parts.push(`and(studio_id.in.(${scope.studioIds.map((id) => JSON.stringify(id)).join(",")}),or(${ranges}))`);
  }
  return parts.length ? parts.join(",") : null;
}

export function dueRangeFilter(ranges: DueStartRange[], after: ReminderScanCursor | null): string | null {
  const iso = (ms: number) => JSON.stringify(new Date(ms).toISOString());
  const afterMs = after ? Date.parse(after.startsAt) : null;
  const parts: string[] = [];
  for (const r of ranges) {
    if (afterMs === null || afterMs < r.fromMs) {
      parts.push(`and(starts_at.gte.${iso(r.fromMs)},starts_at.lt.${iso(r.untilMs)})`);
    } else if (afterMs < r.untilMs) {
      const time = JSON.stringify(after!.startsAt);
      parts.push(`and(starts_at.eq.${time},id.gt.${JSON.stringify(after!.id)})`);
      parts.push(`and(starts_at.gt.${time},starts_at.lt.${iso(r.untilMs)})`);
    }
  }
  return parts.length ? parts.join(",") : null;
}
