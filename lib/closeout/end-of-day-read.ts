import "server-only";
import { getAppointmentPaymentStates, isBilledVisit, type AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { readBilledVisits } from "@/lib/billing/billed-visits";
import { isConsultationService } from "@/lib/booking/consultation";
import { addDays, utcInstantFromLocal } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { buildEndOfDay, visitHasEnded, type DayChart, type DayCheck, type DayVisit, type EndOfDayView } from "@/lib/closeout/end-of-day-model";
import { summarizeConsent, type ConsentSigLite, type ConsentTemplateLite } from "@/lib/consent/signature-status";
import { readInChunks, ROW_CAP } from "@/lib/dashboard/in-chunks";
import { getNextVisitsForRoster } from "@/lib/dashboard/next-visit-for-roster";
import { selectCurrentIntakeByClient, type TodayIntakeRow } from "@/lib/dashboard/today-intake";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createClient } from "@/lib/supabase/server";
import type { AppointmentStatus, IntakeStatus } from "@/lib/types/database";

export type EndOfDayRequest = {
  studio: { id: string; timezone: string; postcare_aftercare_text?: string | null };
  viewer: { practitionerId: string; isOwner: boolean };
  practitionerFilter: string | null;
  day: string;
  todayLocal: string;
  nowIso: string;
};

type Supabase = Awaited<ReturnType<typeof createClient>>;
type One<T> = T | T[] | null;
const one = <T,>(raw: One<T>): T | null => (Array.isArray(raw) ? raw[0] ?? null : raw);

type ClientRow = {
  id: string;
  name: string;
  preferred_name?: string | null;
  archived_at: string | null;
  date_of_birth: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
};
type PractitionerRow = { id: string; display_name: string | null };
type AppointmentRow = {
  id: string;
  starts_at: string;
  ends_at: string | null;
  status: AppointmentStatus;
  client_id: string;
  postcare_email_sent_at: string | null;
  postcare_email_failed_at: string | null;
  postcare_email_claimed_at: string | null;
  postcare_email_send_attempts: number | null;
  client: One<ClientRow>;
  service: One<{ name: string; modality: string | null }>;
  practitioner: One<PractitionerRow>;
};
type SessionRow = {
  id: string;
  appointment_id: string | null;
  client_id: string;
  practitioner_id: string;
  started_at: string;
  modality: string;
  aftercare_and_risks_explained_at: string | null;
  chart_completed_at: string | null;
  chart_completion_tracked: boolean | null;
  laser_entries: Array<{ deleted_at: string | null }> | null;
  client?: One<ClientRow>;
};
type BlockRow = { id: string; session_id: string; probe_lot_number: string | null; sort_order: number };

const clientColumns = (withPreferred: boolean) =>
  `client:clients(id, name, ${preferredNameColumn(withPreferred)}archived_at, date_of_birth, phone, email, address)`;
const SESSION_COLUMNS =
  "id, appointment_id, client_id, practitioner_id, started_at, modality, aftercare_and_risks_explained_at, chart_completed_at, chart_completion_tracked, laser_entries(deleted_at)";

function missingDetails(c: ClientRow): string[] {
  const checks: Array<[string, string | null]> = [["date of birth", c.date_of_birth], ["phone", c.phone], ["email", c.email], ["address", c.address]];
  return checks.filter(([, value]) => !value?.trim()).map(([label]) => label);
}

function clientOf(row: ClientRow): DayVisit["client"] {
  return { id: row.id, displayName: clientDisplayName(row), email: row.email, archived: row.archived_at !== null, missingDetails: missingDetails(row) };
}

async function loadCore(supabase: Supabase, req: EndOfDayRequest) {
  const studioId = req.studio.id;
  const from = utcInstantFromLocal(req.day, "00:00", req.studio.timezone).toISOString();
  const to = utcInstantFromLocal(addDays(req.day, 1), "00:00", req.studio.timezone).toISOString();
  const [appts, walkIns] = await Promise.all([
    readWithPreferredName((withPreferred) => {
      const q = supabase
        .from("appointments")
        .select(
          `id, starts_at, ends_at, status, client_id, postcare_email_sent_at, postcare_email_failed_at, postcare_email_claimed_at, postcare_email_send_attempts, ${clientColumns(withPreferred)}, service:services(name, modality), practitioner:practitioners!appointments_practitioner_same_studio_fk(id, display_name)`,
        )
        .eq("studio_id", studioId)
        .neq("status", "cancelled")
        .gte("starts_at", from)
        .lt("starts_at", to);
      return (req.practitionerFilter ? q.eq("practitioner_id", req.practitionerFilter) : q).order("starts_at", { ascending: true });
    }),
    readWithPreferredName((withPreferred) => {
      const q = supabase
        .from("sessions")
        .select(`${SESSION_COLUMNS}, ${clientColumns(withPreferred)}`)
        .eq("studio_id", studioId)
        .is("appointment_id", null)
        .is("deleted_at", null)
        .gte("started_at", from)
        .lt("started_at", to);
      return (req.practitionerFilter ? q.eq("practitioner_id", req.practitionerFilter) : q).order("started_at", { ascending: true });
    }),
  ]);
  const apptRows = (appts.data ?? []) as unknown as AppointmentRow[];
  const walkInRows = (walkIns.data ?? []) as unknown as SessionRow[];
  if (appts.error || walkIns.error || apptRows.length >= ROW_CAP || walkInRows.length >= ROW_CAP) throw new Error("Failed to load the day");

  const linked = await readInChunks<SessionRow>(apptRows.map((a) => a.id), (chunk) =>
    supabase.from("sessions").select(SESSION_COLUMNS).eq("studio_id", studioId).in("appointment_id", chunk).is("deleted_at", null).order("started_at", { ascending: true }) as never,
  );
  if (!linked.ok) throw new Error("Failed to load the day");
  const electrolysis = [...linked.rows, ...walkInRows].filter((s) => s.modality !== "laser").map((s) => s.id);
  const blocks = await readInChunks<BlockRow>(electrolysis, (chunk) =>
    supabase.from("session_blocks").select("id, session_id, probe_lot_number, sort_order").eq("studio_id", studioId).in("session_id", chunk).is("deleted_at", null).order("sort_order", { ascending: true }),
  );
  if (!blocks.ok) throw new Error("Failed to load the day");
  return { apptRows, walkInRows, linked: linked.rows, blocks: blocks.rows };
}

function chartOf(session: SessionRow, blocks: readonly BlockRow[]): DayChart {
  const own = blocks.filter((b) => b.session_id === session.id);
  return {
    id: session.id,
    startedAt: session.started_at,
    chartedAreas: session.modality === "laser" ? (session.laser_entries ?? []).filter((e) => e.deleted_at === null).length : own.length,
    blockIdsMissingLot: own.filter((b) => !b.probe_lot_number?.trim()).map((b) => b.id),
    aftercareExplainedAt: session.aftercare_and_risks_explained_at,
    chartCompletedAt: session.chart_completed_at,
    chartCompletionTracked: session.chart_completion_tracked,
  };
}

async function loadIntake(supabase: Supabase, studioId: string, clientIds: readonly string[]): Promise<Map<string, IntakeStatus>> {
  const read = await readInChunks<TodayIntakeRow>(clientIds, (chunk) =>
    supabase.from("client_intake_forms").select("client_id, status, created_at").eq("studio_id", studioId).in("client_id", chunk).is("deleted_at", null),
  );
  if (!read.ok) throw new Error("Failed to load intake forms");
  return selectCurrentIntakeByClient(read.rows);
}

async function loadFormsToSign(supabase: Supabase, studioId: string, clientIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const { data, error } = await supabase
    .from("consent_form_templates")
    .select("id, title, form_type, version, is_live")
    .eq("studio_id", studioId)
    .eq("status", "active")
    .eq("is_live", true)
    .in("form_type", ["general", "treatment_consent", "policy_acknowledgement"]);
  if (error) throw new Error("Failed to load consent forms");
  const templates = (data ?? []) as ConsentTemplateLite[];
  if (templates.length === 0) return out;
  const read = await readInChunks<ConsentSigLite & { client_id: string; template_id: string }>(clientIds, (chunk) =>
    supabase
      .from("client_consent_signatures")
      .select("client_id, template_id, template_version, response, signed_at")
      .eq("studio_id", studioId)
      .in("template_id", templates.map((t) => t.id))
      .in("client_id", chunk)
      .order("signed_at", { ascending: false }),
  );
  if (!read.ok) throw new Error("Failed to load consent forms");
  for (const clientId of clientIds) {
    const latest = new Map<string, ConsentSigLite>();
    for (const s of read.rows) if (s.client_id === clientId && !latest.has(s.template_id)) latest.set(s.template_id, s);
    out.set(clientId, summarizeConsent(templates, latest).needsAttention);
  }
  return out;
}

async function studioUsesPayments(supabase: Supabase, studioId: string): Promise<boolean> {
  const [account, settled] = await Promise.all([
    supabase.rpc("get_studio_payment_settings_display", { p_studio_id: studioId, p_stripe_livemode: inferStripeLivemode() }),
    supabase.from("appointment_settlements").select("id").eq("studio_id", studioId).limit(1),
  ]);
  // Constraint: a failed read keeps unpaid visits listed; it is never taken as a studio that records no payments.
  if (account.error || settled.error) return true;
  const row = (Array.isArray(account.data) ? account.data[0] : account.data) as { account_status?: string | null } | null | undefined;
  return Boolean(row?.account_status) || (settled.data ?? []).length > 0;
}

type Payments = { states: Map<string, AppointmentPaymentState>; billed: Set<string>; transferPending: Set<string>; used: boolean; complete: boolean };

async function loadPayments(supabase: Supabase, studioId: string, timezone: string, appointmentIds: readonly string[], viewerIsOwner: boolean): Promise<Payments> {
  const states = await getAppointmentPaymentStates(studioId, appointmentIds, timezone, viewerIsOwner);
  const billed = new Set(appointmentIds.filter((id) => isBilledVisit(states, id)));
  const bills = await readBilledVisits(supabase, studioId, [...billed]);
  const transferPending = new Set<string>();
  if (bills.ok) for (const [id, bill] of bills.billed) if (bill.externals.some((e) => e.state === "pending_confirmation")) transferPending.add(id);
  const unpaid = [...states.values()].some((s) => s === "chargeable" || s === "no_session");
  return {
    states,
    billed,
    transferPending,
    used: billed.size > 0 || !unpaid || (await studioUsesPayments(supabase, studioId)),
    complete: bills.ok && appointmentIds.every((id) => states.has(id) && (states.get(id) !== "unavailable" || billed.has(id))),
  };
}

export async function loadEndOfDay(req: EndOfDayRequest): Promise<EndOfDayView> {
  const supabase = await createClient();
  const studioId = req.studio.id;
  const nowMs = Date.parse(req.nowIso);
  const core = await loadCore(supabase, req);

  const past = core.apptRows.filter((a) => a.status !== "confirmed" || visitHasEnded({ startsAt: a.starts_at, endsAt: a.ends_at }, nowMs));
  const clientIds = [...new Set([...past, ...core.walkInRows].map((r) => r.client_id))];
  const unchecked: DayCheck[] = [];
  const check = async <T,>(name: DayCheck, work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work();
    } catch {
      unchecked.push(name);
      return null;
    }
  };
  const [intake, forms, next, payments] = await Promise.all([
    check("intake", () => loadIntake(supabase, studioId, clientIds)),
    check("forms", () => loadFormsToSign(supabase, studioId, clientIds)),
    check("next_visit", () => getNextVisitsForRoster(supabase, studioId, past, req.nowIso)),
    // Security: money is the owner's; no payment table is read for anyone else.
    req.viewer.isOwner && past.length > 0 ? check("payments", () => loadPayments(supabase, studioId, req.studio.timezone, past.map((a) => a.id), req.viewer.isOwner)) : null,
  ]);
  if (payments && !payments.complete) unchecked.push("payments");

  const postcareConfigured = Boolean(req.studio.postcare_aftercare_text?.trim());
  const visits: DayVisit[] = [];
  for (const a of core.apptRows) {
    const client = one(a.client);
    if (!client) throw new Error("Failed to load the day");
    const service = one(a.service);
    const practitioner = one(a.practitioner);
    const state = payments?.states.get(a.id);
    visits.push({
      appointmentId: a.id,
      status: a.status,
      startsAt: a.starts_at,
      endsAt: a.ends_at,
      client: clientOf(client),
      service: service ? { name: service.name, consultation: isConsultationService(service as Parameters<typeof isConsultationService>[0]) } : null,
      practitioner: practitioner ? { id: practitioner.id, name: practitioner.display_name?.trim() || "Another practitioner" } : null,
      charts: core.linked.filter((s) => s.appointment_id === a.id).map((s) => chartOf(s, core.blocks)),
      postcare: {
        configured: postcareConfigured,
        sentAt: a.postcare_email_sent_at,
        failedAt: a.postcare_email_failed_at,
        claimedAt: a.postcare_email_claimed_at,
        attempts: a.postcare_email_send_attempts ?? 0,
      },
      intake: intake?.get(a.client_id) ?? null,
      formsToSign: forms?.get(a.client_id) ?? 0,
      payment: payments && state ? { state, billed: payments.billed.has(a.id), transferPending: payments.transferPending.has(a.id) } : null,
      hasNextVisit: next ? next.has(a.id) : null,
    });
  }
  for (const s of core.walkInRows) {
    const client = one(s.client ?? null);
    if (!client) throw new Error("Failed to load the day");
    visits.push({
      appointmentId: null,
      status: null,
      startsAt: s.started_at,
      endsAt: null,
      client: clientOf(client),
      service: null,
      practitioner: null,
      charts: [chartOf(s, core.blocks)],
      postcare: { configured: false, sentAt: null, failedAt: null, claimedAt: null, attempts: 0 },
      intake: intake?.get(s.client_id) ?? null,
      formsToSign: forms?.get(s.client_id) ?? 0,
      payment: null,
      hasNextVisit: null,
    });
  }

  const paymentsUsed = payments?.used ?? true;
  return {
    ...buildEndOfDay(visits, {
      nowMs,
      todayLocal: req.todayLocal,
      viewerPractitionerId: req.viewer.practitionerId,
      viewerIsOwner: req.viewer.isOwner,
      paymentsUsed,
    }),
    unchecked,
    paymentsUsed,
  };
}
