import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  claimEmailSendOutcome,
  logEmailFailure,
  recordEmailResult,
  recordEmailResultSettled,
  sendEmailSafely,
  type EmailSendResult,
} from "@/lib/email/send-appointment";
import { studioEmailIdentity, type StudioEmailIdentity } from "@/lib/email/studio-identity";
import { buildRebookingReminderEmail } from "@/lib/email/templates/rebooking-reminder";
import { generateOptionalEmailOptOutToken } from "@/lib/email/optional-email-opt-out-token";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { studioManagesAppointments } from "@/lib/booking/client-self-service-policy";
import { readWithOptionalColumn } from "@/lib/db/missing-column";


export const REBOOKING_REMINDERS_ROUTE_MAX_DURATION_SECONDS = 60;
export const REBOOKING_REMINDERS_RUN_BUDGET_MS = 25_000;
export const REBOOKING_REMINDERS_MAX_SENDS_PER_RUN = 100;
const STUDIO_PAGE_SIZE = 200;

type SendInput = {
  to: string;
  subject: string;
  html: string;
  text: string;
  studioIdentity: StudioEmailIdentity;
};

export type RebookingReminderDeps = {
  admin: SupabaseClient;
  send?: (input: SendInput) => Promise<EmailSendResult>;
  appOrigin?: () => string;
  now?: () => number;
  startAt?: string;
};

export type RebookingReminderSummary = {
  ok: boolean;
  studios: number;
  sent: number;
  failed: number;
  skipped: number;
};

type StudioRow = {
  id: string;
  name: string | null;
  slug: string | null;
  owner_email: string | null;
  postcare_contact_email: string | null;
  studio_managed_appointments?: unknown;
};

type Candidate = { appointment_id: string; client_id: string };

// Constraint: a timeout or unknown outcome may have been delivered, so it is never retried.
const UNCERTAIN_FAILURES: ReadonlySet<EmailSendResult extends infer R ? R extends { ok: false; error: infer E } ? E : never : never> = new Set(["timeout", "unknown"]);

export async function runRebookingReminders(deps: RebookingReminderDeps): Promise<RebookingReminderSummary> {
  const { admin } = deps;
  const send = deps.send ?? ((input: SendInput) => sendEmailSafely(input));
  const origin = (deps.appOrigin ?? getRequiredAppOrigin)();
  const clock = deps.now ?? Date.now;
  const deadline = clock() + REBOOKING_REMINDERS_RUN_BUDGET_MS;
  const summary: RebookingReminderSummary = { ok: true, studios: 0, sent: 0, failed: 0, skipped: 0 };

  const startAt = deps.startAt ?? crypto.randomUUID();
  const query = (after: string | null, from: "start" | "wrap", include: boolean) => {
    const columns: string = `id, name, slug, owner_email, postcare_contact_email${include ? ", studio_managed_appointments" : ""}`;
    let q = admin.from("studios").select(columns).eq("send_rebooking_reminders", true);
    q = after === null ? (from === "start" ? q.gte("id", startAt) : q) : q.gt("id", after);
    if (from === "wrap") q = q.lt("id", startAt);
    return q.order("id").limit(STUDIO_PAGE_SIZE);
  };
  const page = (after: string | null, from: "start" | "wrap") =>
    readWithOptionalColumn("studio_managed_appointments", (include) => query(after, from, include));

  const studios: StudioRow[] = [];
  for (const from of ["start", "wrap"] as const) {
    let after: string | null = null;
    for (;;) {
      const { data, error } = await page(after, from);
      if (error) return { ...summary, ok: false };
      const rows = (data ?? []) as unknown as StudioRow[];
      studios.push(...rows);
      if (rows.length < STUDIO_PAGE_SIZE || clock() >= deadline) break;
      after = rows[rows.length - 1]!.id;
    }
  }

  for (const studio of studios) {
    const remaining = REBOOKING_REMINDERS_MAX_SENDS_PER_RUN - summary.sent - summary.failed;
    if (remaining <= 0 || clock() >= deadline) break;
    const slug = studio.slug?.trim();
    const studioName = studio.name?.trim();
    if (!slug || !studioName) continue;
    summary.studios += 1;

    const { data: due, error: listError } = await admin.rpc("list_due_rebooking_reminders", {
      p_studio_id: studio.id,
      p_limit: remaining,
    });
    if (listError) {
      summary.ok = false;
      continue;
    }

    for (const c of (due ?? []) as Candidate[]) {
      if (clock() >= deadline) break;
      const token = generateOptionalEmailOptOutToken(studio.id, c.client_id);
      if (!token) {
        summary.ok = false;
        summary.skipped += 1;
        continue;
      }
      const claim = await claimEmailSendOutcome(admin, c.appointment_id, "rebooking_reminder");
      if (claim !== "claimed") {
        if (claim === "unavailable") summary.ok = false;
        summary.skipped += 1;
        continue;
      }

      const { data: client, error: clientError } = await admin
        .from("clients")
        .select("email")
        .eq("id", c.client_id)
        .eq("studio_id", studio.id)
        .maybeSingle();
      if (clientError) {
        await recordEmailResult(admin, c.appointment_id, "rebooking_reminder", false);
        summary.ok = false;
        summary.failed += 1;
        continue;
      }
      const to = (client as { email: string | null } | null)?.email?.trim() ?? "";
      if (!to) {
        await recordEmailResult(admin, c.appointment_id, "rebooking_reminder", false);
        summary.failed += 1;
        continue;
      }

      const email = buildRebookingReminderEmail({
        studioName,
        bookingUrl: studioManagesAppointments(studio) ? null : `${origin}/book/${encodeURIComponent(slug)}`,
        optOutUrl: `${origin}/email-opt-out/${encodeURIComponent(token)}`,
      });
      let result: EmailSendResult;
      try {
        result = await send({ to, ...email, studioIdentity: studioEmailIdentity(studio) });
      } catch {
        result = { ok: false, error: "unknown", retryable: true };
      }
      const mayHaveBeenDelivered = result.ok || UNCERTAIN_FAILURES.has(result.error);
      let recorded = await recordEmailResultSettled(admin, c.appointment_id, "rebooking_reminder", mayHaveBeenDelivered);
      if (!recorded && mayHaveBeenDelivered) {
        recorded = await recordEmailResultSettled(admin, c.appointment_id, "rebooking_reminder", true);
      }
      if (!recorded) summary.ok = false;
      if (result.ok) {
        summary.sent += 1;
        continue;
      }
      summary.ok = false;
      summary.failed += 1;
      logEmailFailure({ appointmentId: c.appointment_id, emailType: "rebooking_reminder", error: result.error, retryable: !mayHaveBeenDelivered && result.retryable, studioId: studio.id });
    }
  }
  return summary;
}
