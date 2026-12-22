import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { isConsultationService } from "@/lib/booking/consultation";
import { localDateString } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { loadMyDismissals, restoreResolvedDismissals } from "@/lib/dashboard/attention-dismissal-store";
import { dashboardDismissalsEnabled } from "@/lib/dashboard/dismissals-gate";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { readAppointmentsKeyset } from "@/lib/finance/statement-money-read";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import { buildFollowUps, splitHidden, type ContactAnswer, type FollowUpAppointment, type FollowUpClient, type FollowUpPlan, type FollowUpRow, type Hidden } from "./follow-up-model";

const PAGE = 1000;
const MAX_PAGES = 50;
const CLEAR_CAP = 25;

export type FollowUpView = {
  todayLocal: string;
  followUp: FollowUpRow[];
  hidden: Array<FollowUpRow & { hidden: Hidden }>;
  paused: FollowUpRow[] | null;
  finished: FollowUpRow[];
  hiding: "on" | "off" | "unavailable";
  hiddenCapped: boolean;
};
export type FollowUpRead =
  | { access: "refused" }
  | { access: "granted"; ok: false; reason: "read_failed" | "too_many_appointments" }
  | { access: "granted"; ok: true; view: FollowUpView };

type Page<Row> = { data: Row[] | null; error: { code?: string | null; message?: string | null } | null };

async function readAll<Row extends { id: string }>(page: (afterId: string | null) => PromiseLike<Page<Row>>, optionalColumn?: string): Promise<{ rows: Row[] } | { failed: "column_missing" | "read" }> {
  const rows: Row[] = [];
  for (let i = 0; i < MAX_PAGES; i++) {
    const { data, error } = await page(rows.at(-1)?.id ?? null);
    if (error || !data) return { failed: optionalColumn && isMissingColumnError(error, optionalColumn) ? "column_missing" : "read" };
    rows.push(...data);
    if (data.length < PAGE) return { rows };
  }
  return { failed: "read" };
}

type ClientDb = { id: string; name: string; preferred_name?: string | null; paused_at?: string | null };

async function readClients(db: SupabaseClient, studioId: string): Promise<{ clients: FollowUpClient[]; pauseKnown: boolean } | null> {
  const read = (withPause: boolean) =>
    readAll<ClientDb>((afterId) =>
      readWithPreferredName((withPreferred) => {
        const q = db.from("clients").select(`id, ${preferredNameColumn(withPreferred)}${withPause ? "paused_at, " : ""}name`).eq("studio_id", studioId).is("archived_at", null);
        return (afterId === null ? q : q.gt("id", afterId)).order("id").limit(PAGE) as unknown as PromiseLike<Page<ClientDb>>;
      }),
      withPause ? "paused_at" : undefined,
    );
  // Constraint: clients.paused_at may not exist yet. Then nobody is paused and no Paused list is offered.
  let pauseKnown = true;
  let got = await read(true);
  if ("failed" in got && got.failed === "column_missing") {
    pauseKnown = false;
    got = await read(false);
  }
  if ("failed" in got) return null;
  return { clients: got.rows.map((c) => ({ id: c.id, displayName: clientDisplayName(c), pausedAt: c.paused_at ?? null })), pauseKnown };
}

async function readPlans(db: SupabaseClient, studioId: string): Promise<FollowUpPlan[] | null> {
  type Row = { id: string; client_id: string; status: string; closed_at: string | null };
  const got = await readAll<Row>((afterId) => {
    const q = db.from("treatment_plans").select("id, client_id, status, closed_at").eq("studio_id", studioId);
    return (afterId === null ? q : q.gt("id", afterId)).order("id").limit(PAGE) as unknown as PromiseLike<Page<Row>>;
  });
  return "failed" in got ? null : got.rows.map((p) => ({ clientId: p.client_id, status: p.status, closedAt: p.closed_at }));
}

// Constraint: a visit the client moved online is saved as cancelled. Older ones carry only this reason.
const MOVED_REASON = "Rescheduled via email link";

type Ending = Pick<FollowUpAppointment, "bookedAt" | "cancelledAt" | "cancelledBy" | "moved">;
const NOT_ENDED: Ending = { bookedAt: null, cancelledAt: null, cancelledBy: null, moved: false };

async function readEndings(db: SupabaseClient, studioId: string): Promise<Map<string, Ending> | null> {
  type Row = { id: string; created_at: string | null; cancelled_at: string | null; cancelled_by: string | null; cancellation_kind: string | null; cancellation_reason: string | null };
  const got = await readAll<Row>((afterId) => {
    const q = db.from("appointments").select("id, created_at, cancelled_at, cancelled_by, cancellation_kind, cancellation_reason").eq("studio_id", studioId).in("status", ["cancelled", "no_show"]);
    return (afterId === null ? q : q.gt("id", afterId)).order("id").limit(PAGE) as unknown as PromiseLike<Page<Row>>;
  });
  return "failed" in got ? null : new Map(got.rows.map((r) => [r.id, { bookedAt: r.created_at, cancelledAt: r.cancelled_at, cancelledBy: r.cancelled_by, moved: r.cancellation_kind === "rescheduled" || r.cancellation_reason === MOVED_REASON }]));
}

async function readContactAnswers(db: SupabaseClient, studioId: string, appointmentIds: string[]): Promise<Map<string, ContactAnswer>> {
  type Row = { appointment_id: string; answer: unknown };
  // Security: takes only the contact answer. The same record can hold the client's private note.
  const got = await readInChunks<Row>(appointmentIds, (chunk) =>
    db
      .from("appointment_audit")
      .select("appointment_id, answer:details->follow_up_allowed")
      .eq("studio_id", studioId)
      .eq("action", "cancelled")
      .in("appointment_id", chunk)
      .order("created_at", { ascending: true }) as unknown as PromiseLike<Page<Row>>,
  );
  return new Map(got.ok ? got.rows.map((r) => [r.appointment_id, r.answer === true ? "yes" : r.answer === false ? "no" : "unknown"]) : []);
}

async function readConsultationServiceIds(db: SupabaseClient, studioId: string): Promise<Set<string> | null> {
  type Row = { id: string; name: string; modality: string | null };
  const got = await readAll<Row>((afterId) => {
    const q = db.from("services").select("id, name, modality").eq("studio_id", studioId);
    return (afterId === null ? q : q.gt("id", afterId)).order("id").limit(PAGE) as unknown as PromiseLike<Page<Row>>;
  });
  return "failed" in got ? null : new Set(got.rows.filter((s) => isConsultationService(s as Parameters<typeof isConsultationService>[0])).map((s) => s.id));
}

export async function loadFollowUps(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  now: Date,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<FollowUpRead> {
  // Security: the list names clients across the whole studio, so it is owner-only and refused before any read.
  if (practitioner.role !== "owner") return { access: "refused" };
  const db = supabaseClient ?? (await createClient());
  const hidingOn = dashboardDismissalsEnabled();
  const [people, appointments, endings, plans, consultationServiceIds, stored] = await Promise.all([
    readClients(db, studio.id),
    readAppointmentsKeyset(db, studio.id, {}),
    readEndings(db, studio.id),
    readPlans(db, studio.id),
    readConsultationServiceIds(db, studio.id),
    hidingOn ? loadMyDismissals(studio.id) : null,
  ]);
  if (!appointments.ok) return { access: "granted", ok: false, reason: appointments.reason };
  if (!people || !endings || !plans || !consultationServiceIds) return { access: "granted", ok: false, reason: "read_failed" };

  const todayLocal = localDateString(now, studio.timezone);
  const lists = buildFollowUps({
    clients: people.clients,
    appointments: appointments.rows.map((a) => ({ id: a.id, clientId: a.clientId, startsAt: a.startsAt, status: a.status, serviceId: a.serviceId, ...(endings.get(a.id) ?? NOT_ENDED) })),
    plans,
    consultationServiceIds,
    timezone: studio.timezone,
    todayLocal,
  });
  const asked = lists.followUp.flatMap((r) => (r.contactAppointmentId === null ? [] : [r.contactAppointmentId]));
  const answers = await readContactAnswers(db, studio.id, asked);
  const followUp = lists.followUp.map((r) => (r.contactAppointmentId === null ? r : { ...r, contact: answers.get(r.contactAppointmentId) ?? "unknown" }));
  const rows = stored?.ok ? stored.rows : [];
  const { shown, hidden, spentKeys } = splitHidden(followUp, rows, todayLocal);
  if (spentKeys.length > 0) await restoreResolvedDismissals(studio.id, spentKeys.slice(0, CLEAR_CAP), rows);
  return {
    access: "granted",
    ok: true,
    view: {
      todayLocal,
      followUp: shown,
      hidden,
      paused: people.pauseKnown ? lists.paused : null,
      finished: lists.finished,
      hiding: !hidingOn ? "off" : stored?.ok ? "on" : "unavailable",
      hiddenCapped: stored?.ok === true && stored.capped,
    },
  };
}
