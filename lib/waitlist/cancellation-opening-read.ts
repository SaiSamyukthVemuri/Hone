import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

import { isBookableByNewClient } from "@/lib/booking/consultation";
import { fetchPublicSlotsForDates } from "@/lib/booking/public-slot-range";
import { pickDayWindow, protectedIntervals, reservationWindowStartUtc, type ReservationRow } from "@/lib/booking/slots";
import { getStudioWideDaySafe, getStudioWideOverrideDaySafe } from "@/lib/booking/studio-wide-availability";
import { localDateString, localDayOfWeek, utcInstantFromLocal } from "@/lib/booking/tz";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { fetchAllRows } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import type { Practitioner, Studio } from "@/lib/types/database";
import {
  buildCancellationOpening,
  freedMinutes,
  startsUsingFreedTime,
  type CancellationOpening,
  type ConsultationInOpening,
  type FreedTime,
  type InvitedStatus,
  type OfferedStart,
  type WaitlistPerson,
} from "@/lib/waitlist/cancellation-opening";
import { waitlistDeclineAnswersEnabled } from "@/lib/waitlist/decline-answers-gate";
import { joinedAtClaim, mayRenderAsWait } from "@/lib/waitlist/entry-provenance";
import { readFollowUps } from "@/lib/waitlist/followups-owner";
import { isAvailabilityPreference, type AvailabilityPreference } from "@/lib/waitlist/join-profile";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OpeningViewer = {
  studio: Pick<Studio, "id" | "slug" | "timezone" | "buffer_minutes">;
  practitioner: Pick<Practitioner, "role" | "user_id">;
};

export type FreedTimeRead = { kind: "none" } | { kind: "unavailable" } | { kind: "ok"; freed: FreedTime };
export type OpeningRead = { kind: "unavailable" } | { kind: "ok"; opening: CancellationOpening };
export type StartsRead = { ok: true; starts: OfferedStart[]; beyondRange: boolean } | { ok: false };

function logUnavailable(part: string, studioId: string, code: string): void {
  console.error(JSON.stringify({ event: "waitlist_opening_read_failed", part, studioId, code, timestamp: new Date().toISOString() }));
}

export async function readFreedTime(db: SupabaseClient, viewer: OpeningViewer, appointmentId: string, now: Date): Promise<FreedTimeRead> {
  // Security: the new-client waitlist is owner only, so nobody else reaches a read here.
  if (viewer.practitioner.role !== "owner" || !UUID.test(appointmentId)) return { kind: "none" };
  const { data, error } = await db
    .from("appointments")
    .select("id, starts_at, ends_at, status, practitioner_id, practitioner:practitioners!appointments_practitioner_same_studio_fk(display_name)")
    .eq("id", appointmentId)
    .eq("studio_id", viewer.studio.id)
    .maybeSingle<{
      id: string;
      starts_at: string;
      ends_at: string;
      status: string;
      practitioner_id: string | null;
      practitioner: { display_name: string | null } | null;
    }>();
  if (error) {
    logUnavailable("appointment", viewer.studio.id, dbErrorCode(error));
    return { kind: "unavailable" };
  }
  if (!data || data.status !== "cancelled" || !(Date.parse(data.ends_at) > Date.parse(data.starts_at)) || !(Date.parse(data.starts_at) > now.getTime())) {
    return { kind: "none" };
  }
  return {
    kind: "ok",
    freed: {
      appointmentId: data.id,
      practitionerId: data.practitioner_id,
      practitionerName: data.practitioner?.display_name ?? null,
      startsAt: data.starts_at,
      endsAt: data.ends_at,
    },
  };
}

export async function readConsultationStarts(studio: OpeningViewer["studio"], freed: FreedTime, serviceId: string): Promise<StartsRead> {
  if (!studio.slug) return { ok: false };
  try {
    const date = localDateString(new Date(freed.startsAt), studio.timezone);
    const range = await fetchPublicSlotsForDates({ slug: studio.slug, serviceId, dates: [date] });
    if (!range.ok) return range.reason === "no_open_days" ? { ok: true, starts: [], beyondRange: false } : { ok: false };
    return { ok: true, starts: startsUsingFreedTime(freed, range.slots), beyondRange: range.skippedOutsideHorizon.length > 0 };
  } catch {
    return { ok: false };
  }
}

async function readTimeIsOpen(db: SupabaseClient, studio: OpeningViewer["studio"], freed: FreedTime, minutes: number): Promise<boolean | null> {
  const from = Date.parse(freed.startsAt);
  const date = localDateString(new Date(from), studio.timezone);
  const buffer = Math.max(0, studio.buffer_minutes ?? 0);
  const end = from + minutes * 60_000;
  const protectedEnd = end + buffer * 60_000;
  try {
    const [override, blockouts, reservations] = await Promise.all([
      getStudioWideOverrideDaySafe(db, studio.id, date),
      db.from("studio_blockouts").select("starts_on").eq("studio_id", studio.id).lte("starts_on", date).gte("ends_on", date).limit(1),
      fetchAllRows<ReservationRow>((a, b) =>
        db
          .from("studio_calendar_reservations")
          .select("starts_at, ends_at, source_kind, source_id")
          .eq("studio_id", studio.id)
          .lt("starts_at", new Date(protectedEnd).toISOString())
          .gt("ends_at", reservationWindowStartUtc(new Date(from), buffer).toISOString())
          .order("starts_at", { ascending: true })
          .order("id", { ascending: true })
          .range(a, b),
      ),
    ]);
    if (blockouts.error || !blockouts.data || reservations.error || !reservations.data) return null;
    if (blockouts.data.length > 0) return false;
    const hours = pickDayWindow(override ?? (await getStudioWideDaySafe(db, studio.id, localDayOfWeek(new Date(from), studio.timezone))), null);
    if (!hours.isOpen || !hours.openTime || !hours.closeTime) return false;
    if (from < utcInstantFromLocal(date, hours.openTime, studio.timezone).getTime()) return false;
    if (end > utcInstantFromLocal(date, hours.closeTime, studio.timezone).getTime()) return false;
    return !protectedIntervals(reservations.data, buffer).some((c) => from < c.end && protectedEnd > c.start);
  } catch {
    return null;
  }
}

type InvitationRow = { entry_id: string; expires_at: string; redeemed_at: string | null };

async function readInvitedStatuses(db: SupabaseClient, studioId: string, entryIds: string[], now: Date): Promise<Map<string, InvitedStatus> | null> {
  const statuses = new Map<string, InvitedStatus>();
  if (entryIds.length === 0) return statuses;
  const read = await readInChunks<InvitationRow>(entryIds, async (chunk) => {
    const res: { data: InvitationRow[] | null; error: unknown } = await db
      .from("new_client_waitlist_invitations")
      .select("entry_id,expires_at,redeemed_at")
      .eq("studio_id", studioId)
      .in("entry_id", chunk)
      .is("expired_at", null)
      .is("released_at", null)
      .is("declined_at", null);
    return { data: res.data, error: res.error ? "read_failed" : res.data ? null : "no_data" };
  });
  if (!read.ok) return null;
  for (const row of read.rows) {
    if (row.redeemed_at === null) statuses.set(row.entry_id, Date.parse(row.expires_at) <= now.getTime() ? "invitation_ran_out" : "invited");
    else if (!statuses.has(row.entry_id)) statuses.set(row.entry_id, "invitation_used");
  }
  return statuses;
}

type EntryRow = { id: string; name: string | null; status: string; joined_at: string | null; joined_at_provenance: string | null };

export async function loadCancellationOpening(db: SupabaseClient, viewer: OpeningViewer, freed: FreedTime, now: Date): Promise<OpeningRead> {
  const { studio, practitioner } = viewer;
  if (practitioner.role !== "owner") return { kind: "unavailable" };
  const fail = (part: string, code = "unknown"): OpeningRead => {
    logUnavailable(part, studio.id, code);
    return { kind: "unavailable" };
  };

  const [entries, preferences, services, followUps] = await Promise.all([
    fetchAllRows<EntryRow>((from, to) =>
      db
        .from("new_client_waitlist_entries")
        .select("id,name,status,joined_at,joined_at_provenance")
        .eq("studio_id", studio.id)
        .in("status", ["waiting", "claimed", "invited"])
        .order("joined_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<{ entry_id: string; preference: string }>((from, to) =>
      db
        .from("new_client_waitlist_entry_preferences")
        .select("entry_id,preference")
        .eq("studio_id", studio.id)
        .order("entry_id", { ascending: true })
        .range(from, to),
    ),
    db.from("services").select("id, name, modality, active, default_duration_minutes").eq("studio_id", studio.id).order("name"),
    waitlistDeclineAnswersEnabled() ? readFollowUps(studio.id, practitioner.user_id) : null,
  ]);
  if (entries.error || !entries.data) return fail("entries");
  if (preferences.error || !preferences.data) return fail("preferences");
  if (services.error || !services.data) return fail("services", services.error ? dbErrorCode(services.error) : "unknown");
  if (followUps?.kind === "unknown") return fail("follow_ups");

  const consultations = (services.data as Array<{ id: string; name: string; modality: string | null; active: boolean | null; default_duration_minutes: number }>).filter(
    (s) => isBookableByNewClient({ name: s.name, modality: s.modality, active: s.active === true }),
  );
  const invitedIds = entries.data.filter((e) => e.status === "invited").map((e) => e.id);
  const [starts, invitedStatuses] = await Promise.all([
    Promise.all(consultations.map((s) => readConsultationStarts(studio, freed, s.id))),
    readInvitedStatuses(db, studio.id, invitedIds, now),
  ]);
  if (!invitedStatuses) return fail("invitations");
  const offered: ConsultationInOpening[] = [];
  let beyondRange = false;
  for (const [i, s] of consultations.entries()) {
    const read = starts[i];
    if (!read?.ok) return fail("starts");
    beyondRange ||= read.beyondRange;
    offered.push({ id: s.id, name: s.name, modality: s.modality, minutes: s.default_duration_minutes, starts: read.starts });
  }

  const shortest = Math.min(...offered.map((s) => s.minutes));
  let timeIsOpen = false;
  if (!beyondRange && shortest <= freedMinutes(freed) && offered.every((s) => s.starts.length === 0)) {
    const open = await readTimeIsOpen(db, studio, freed, shortest);
    if (open === null) return fail("freed_time");
    timeIsOpen = open;
  }

  const preferenceByEntry = new Map<string, AvailabilityPreference>();
  for (const p of preferences.data) if (isAvailabilityPreference(p.preference)) preferenceByEntry.set(p.entry_id, p.preference);
  const review = new Set(followUps?.kind === "ok" ? followUps.rows.filter((r) => r.status === "open").map((r) => r.entryId) : []);
  const people: WaitlistPerson[] = entries.data.map((e) => {
    const claim = joinedAtClaim(e.joined_at_provenance, e.joined_at);
    return {
      entryId: e.id,
      name: e.name?.trim() || "Unnamed",
      joinedAt: mayRenderAsWait(claim) ? claim.joinedAt : null,
      status: invitedStatuses.get(e.id) ?? (e.status as WaitlistPerson["status"]),
      dayPreference: preferenceByEntry.get(e.id) ?? null,
      needsReview: review.has(e.id),
    };
  });
  return { kind: "ok", opening: buildCancellationOpening({ freed, timeZone: studio.timezone, services: offered, beyondRange, timeIsOpen, people }) };
}
