import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_ATTEMPTS } from "@/lib/cron/reminder-candidate-query";
import { CRON_INTERVAL_MINUTES, REMINDER_WINDOW_MINUTES } from "@/lib/cron/reminder-schedule";
import { loadReminderChoices } from "@/lib/portal/reminder-preferences";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { decideReminderSend } from "@/lib/sms/reminder-quiet-hours";

const MINUTE = 60_000;
const TELL = "Let the client know the new time.";
const WENT_OUT = `A reminder already went out for an earlier time. Hone will not send one for the new time. ${TELL}`;
const USED_UP = `Hone tried to send a reminder for an earlier time and could not. It will not send one for the new time. ${TELL}`;
const UNKNOWN = `Hone could not check whether a reminder will go out for the new time. ${TELL}`;
const NO_EMAIL = " The client has no email address in Hone, so they were not sent the new time either.";
const NOT_EMAILED = " The client was not emailed the new time either.";

const KINDS = ["24h", "2h"] as const;
type Mark = `${"" | "sms_"}reminder_${(typeof KINDS)[number]}`;
type Row = Record<`${Mark}_sent_at`, string | null> &
  Record<`${Mark}_send_attempts`, number> & {
    studio: { timezone: string | null; send_24h_reminders: boolean; send_2h_reminders: boolean } &
      Parameters<typeof passesConsentGate>[0]["studio"];
    client: { email: string | null; pending_email: string | null; archived_at: string | null } &
      Parameters<typeof passesConsentGate>[0]["client"];
  };

const COLUMNS =
  "reminder_24h_sent_at, reminder_24h_send_attempts, reminder_2h_sent_at, reminder_2h_send_attempts, " +
  "sms_reminder_24h_sent_at, sms_reminder_24h_send_attempts, sms_reminder_2h_sent_at, sms_reminder_2h_send_attempts, " +
  "studio:studios(timezone, send_24h_reminders, send_2h_reminders, send_confirmation_sms, send_24h_sms_reminders, send_2h_sms_reminders), " +
  "client:clients(email, pending_email, phone, sms_consent_at, sms_opted_out_at, archived_at)";

// Constraint: remove this file once a move makes reminders due again for the new time.
export async function moveReminderNotice(
  admin: SupabaseClient,
  move: { studioId: string; appointmentId: string; clientId: string; newStartsAt: string },
): Promise<string | null> {
  try {
    const { data, error } = await admin
      .from("appointments")
      .select(COLUMNS)
      .eq("id", move.appointmentId)
      .eq("studio_id", move.studioId)
      .maybeSingle();
    if (error || !data) return UNKNOWN;
    const row = data as unknown as Row;
    const marks = KINDS.flatMap((kind): Mark[] => [`reminder_${kind}`, `sms_reminder_${kind}`]);
    const sent = marks.some((mark) => row[`${mark}_sent_at`] !== null);
    if (!sent && !marks.some((mark) => row[`${mark}_send_attempts`] >= MAX_ATTEMPTS)) return null;

    const stillDue = await reminderStillDue(admin, move, row);
    if (stillDue === null) return UNKNOWN;
    if (stillDue) return null;
    const notEmailed = row.client.email ? "" : row.client.pending_email ? NOT_EMAILED : NO_EMAIL;
    return (sent ? WENT_OUT : USED_UP) + notEmailed;
  } catch {
    return UNKNOWN;
  }
}

async function reminderStillDue(
  admin: SupabaseClient,
  move: { studioId: string; clientId: string; newStartsAt: string },
  { studio, client, ...row }: Row,
): Promise<boolean | null> {
  const choices = await loadReminderChoices(admin, move.studioId, move.clientId);
  if (!choices) return null;
  if (client.archived_at) return false;
  const start = Date.parse(move.newStartsAt);
  // Constraint: judge from the next reminder run, one minute late, so a run that just misses is not promised.
  const tick = CRON_INTERVAL_MINUTES * MINUTE;
  const run = (Math.floor(Date.now() / tick) + 1) * tick + MINUTE;
  const unspent = (mark: Mark) => row[`${mark}_sent_at`] === null && row[`${mark}_send_attempts`] < MAX_ATTEMPTS;

  const email = KINDS.some(
    (kind) =>
      unspent(`reminder_${kind}`) &&
      studio[`send_${kind}_reminders`] &&
      choices[`email_${kind}`] &&
      Boolean(client.email ?? client.pending_email) &&
      start - run >= REMINDER_WINDOW_MINUTES[kind].start * MINUTE,
  );
  if (email) return true;

  for (const kind of KINDS) {
    if (!unspent(`sms_reminder_${kind}`) || !choices[`sms_${kind}`]) continue;
    const gate = passesConsentGate({ studio, client, smsType: `reminder_${kind}` });
    if (!gate.ok || decideReminderSend(kind, start, studio.timezone ?? "", run).action === "skip") continue;
    const stop = await lookupPhoneWideSuppression(admin, gate.normalizedPhone);
    return stop.ok ? !stop.suppressed : null;
  }
  return false;
}
