import "server-only";
import type { createClient } from "@/lib/supabase/server";
import { buildCalendarReturnParams } from "@/app/(app)/calendar/calendar-return";
import { localDateString } from "@/lib/booking/tz";
import { waitlistDeclineAnswersEnabled } from "@/lib/waitlist/decline-answers-gate";
import { loadEntryQueuePages } from "@/lib/waitlist/decline-visibility-read";
import { FOLLOW_UP_ANCHOR_PREFIX } from "@/lib/waitlist/follow-up-anchor";
import { readFollowUps } from "@/lib/waitlist/followups-owner";
import { OPERATOR_QUEUE_STATUSES } from "@/lib/waitlist/operator-queue-presence";
import { WAITLIST_PATH, WAITLIST_SECTION_PAGE_SIZE } from "@/lib/waitlist/paths";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import { safeLog } from "@/lib/logging/safe-log";
import { notificationTarget, type NotificationTarget, type StoredNotification } from "./destination";

type Db = Awaited<ReturnType<typeof createClient>>;
export type DestinationViewer = { studioId: string; timezone: string; userId: string | null; isOwner: boolean };
export type Destination = { kind: "open"; href: string } | { kind: "gone" } | { kind: "failed" } | { kind: "details" };

const MOVES_MAX = 20;
// Constraint: the intake is saved just before its notification, on a clock that may differ by a moment.
const CLOCK_SLACK_MS = 60_000;

const open = (href: string): Destination => ({ kind: "open", href });
const GONE: Destination = { kind: "gone" };

function read<T>({ data, error }: { data: unknown; error: unknown }): T | null {
  if (error) throw new Error(`notification_destination:${dbErrorCode(error)}`);
  return (data ?? null) as T | null;
}

async function appointmentHref(db: Db, viewer: DestinationViewer, id: string, followMoves: boolean): Promise<Destination> {
  type Row = { id: string; starts_at: string; rescheduled_to_appointment_id: string | null };
  const load = async (wanted: string) =>
    read<Row>(await db.from("appointments").select("id, starts_at, rescheduled_to_appointment_id").eq("studio_id", viewer.studioId).eq("id", wanted).maybeSingle());
  let row = await load(id);
  if (!row) return GONE;
  for (let i = 0; followMoves && row.rescheduled_to_appointment_id && i < MOVES_MAX; i++) {
    const next: Row | null = await load(row.rescheduled_to_appointment_id);
    if (!next) break;
    row = next;
  }
  return open(`/calendar/${row.id}${buildCalendarReturnParams({ view: "day", day: localDateString(new Date(row.starts_at), viewer.timezone) })}`);
}

async function clientExists(db: Db, viewer: DestinationViewer, clientId: string): Promise<boolean> {
  return read(await db.from("clients").select("id").eq("studio_id", viewer.studioId).eq("id", clientId).maybeSingle()) !== null;
}

async function intakeHref(db: Db, viewer: DestinationViewer, target: Extract<NotificationTarget, { kind: "intake" }>): Promise<Destination> {
  const forms = db.from("client_intake_forms").select("id").eq("studio_id", viewer.studioId).eq("client_id", target.clientId).is("deleted_at", null);
  const found = read<{ id: string }>(
    await (target.intakeId
      ? forms.eq("id", target.intakeId)
      : forms.lte("submitted_at", new Date(Date.parse(target.submittedBy) + CLOCK_SLACK_MS).toISOString()).order("submitted_at", { ascending: false }).limit(1)
    ).maybeSingle(),
  );
  if (found) return open(`/clients/${target.clientId}/intake?intake=${found.id}`);
  if (target.intakeId || !(await clientExists(db, viewer, target.clientId))) return GONE;
  return open(`/clients/${target.clientId}/intake`);
}

async function waitlistHref(db: Db, viewer: DestinationViewer, target: Extract<NotificationTarget, { kind: "waitlist_reply" }>): Promise<Destination> {
  if (!viewer.isOwner) return GONE;
  const replies = await readFollowUps(viewer.studioId, viewer.userId, target.invitationId ?? undefined);
  if (replies.kind !== "ok") {
    safeLog.warn("[notification-destination]", { event: "notification_waitlist_read_failed" });
    return { kind: "failed" };
  }
  const reply = replies.rows.find((r) => (target.followUpId ? r.followupId === target.followUpId : r.invitationId === target.invitationId && r.kind === "decline"));
  if (!reply) return GONE;
  // Constraint: the page lists open replies, and closed ones only while their answers are kept (0327).
  const listed = reply.status === "open" || reply.eraseBy !== null;
  if (listed && waitlistDeclineAnswersEnabled()) return open(`${WAITLIST_PATH}?followup=1#${FOLLOW_UP_ANCHOR_PREFIX}${reply.followupId}`);
  const entry = read<{ id: string; status: string; joined_at: string }>(
    await db.from("new_client_waitlist_entries").select("id, status, joined_at").eq("studio_id", viewer.studioId).eq("id", reply.entryId).maybeSingle(),
  );
  if (!entry || !(OPERATOR_QUEUE_STATUSES as readonly string[]).includes(entry.status)) return GONE;
  const page = (await loadEntryQueuePages(db, viewer.studioId, [{ id: entry.id, status: entry.status, joinedAt: entry.joined_at }], WAITLIST_SECTION_PAGE_SIZE)).get(entry.id) ?? 1;
  return open(`${WAITLIST_PATH}?section=${entry.status}${page > 1 ? `&page=${page}` : ""}#entry-${entry.id}`);
}

export async function resolveDestination(db: Db, viewer: DestinationViewer, notification: StoredNotification): Promise<Destination> {
  const target = notificationTarget(notification);
  try {
    switch (target.kind) {
      case "appointment":
        return await appointmentHref(db, viewer, target.appointmentId, target.followMoves);
      case "intake":
        return await intakeHref(db, viewer, target);
      case "client":
        return (await clientExists(db, viewer, target.clientId)) ? open(`/clients/${target.clientId}`) : GONE;
      case "client_billing":
        return viewer.isOwner && (await clientExists(db, viewer, target.clientId)) ? open(`/clients/${target.clientId}?tab=billing`) : GONE;
      case "waitlist_reply":
        return await waitlistHref(db, viewer, target);
      case "page":
        return open(target.href);
      case "gone":
      case "details":
        return { kind: target.kind };
    }
  } catch (thrown) {
    safeLog.warn("[notification-destination]", { event: "notification_destination_failed", code: thrownErrorClass(thrown) });
    return { kind: "failed" };
  }
}
