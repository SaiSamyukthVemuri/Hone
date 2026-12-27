import { unfinishedVisitHref } from "@/lib/dashboard/unfinished-visits";
import { TODO_DISCLOSURE_LIMIT } from "@/lib/dashboard/todo-model";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { createClient } from "@/lib/supabase/server";

export type MissingRecordType =
  | "unfinished"
  | "charting"
  | "chart_open"
  | "aftercare"
  | "probe_lot"
  | "intake";

export type MissingRecordPriority = 1 | 2 | 3 | 4 | 5;

export type MissingRecordItem = {
  id: string;
  type: MissingRecordType;
  priority: MissingRecordPriority;
  clientId: string;
  clientName: string;
  reason: string;
  date: string | null;
  href: string;
  actionLabel: "Chart appointment" | "Review session" | "Open client" | "Finish visit" | "Open visit" | "Finish chart";
  chip: string;
  sessionId?: string | null;
  appointmentId?: string | null;
};

export type UnchartedAppointment = {
  appointmentId: string;
  clientId: string;
  clientName: string;
  startedAt: string;
};

export type UnfinishedAppointment = {
  appointmentId: string;
  sessionId: string | null;
  clientId: string;
  clientName: string;
  startedAt: string;
};

export type RecordedSession = {
  sessionId: string;
  clientId: string;
  clientName: string;
  startedAt: string;
  hasTreatmentArea: boolean;
  aftercareMarked: boolean;
  probeLotMissing: boolean;
  chartOpen?: boolean;
};

export type IncompleteIntake = {
  clientId: string;
  clientName: string;
};

export type MissingRecordsInput = {
  unchartedAppointments: ReadonlyArray<UnchartedAppointment>;
  unfinishedAppointments?: ReadonlyArray<UnfinishedAppointment>;
  sessions: ReadonlyArray<RecordedSession>;
  incompleteIntakes: ReadonlyArray<IncompleteIntake>;
  limit?: number;
};

export type MissingRecordsAssistant = {
  items: MissingRecordItem[];
  allItems?: MissingRecordItem[];
  allTotal?: number;
  hasItems: boolean;
  totalFound: number;
};

const DEFAULT_LIMIT = TODO_DISCLOSURE_LIMIT;

function clientHref(clientId: string): string {
  return `/clients/${clientId}`;
}

function newerFirst(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? 1 : -1;
}

export function buildMissingRecordsAssistant(
  input: MissingRecordsInput,
): MissingRecordsAssistant {
  const limit = input.limit ?? DEFAULT_LIMIT;
  const candidates: MissingRecordItem[] = [];

  for (const a of input.unfinishedAppointments ?? []) {
    candidates.push({
      id: `unfinished:${a.appointmentId}`,
      type: "unfinished",
      priority: 1,
      clientId: a.clientId,
      clientName: a.clientName,
      reason: "Appointment is past but not marked finished.",
      date: a.startedAt,
      href: unfinishedVisitHref(a),
      actionLabel: a.sessionId ? "Finish visit" : "Open visit",
      chip: "Not finished",
      sessionId: a.sessionId,
      appointmentId: a.appointmentId,
    });
  }

  for (const a of input.unchartedAppointments) {
    candidates.push({
      id: `charting:${a.appointmentId}`,
      type: "charting",
      priority: 1,
      clientId: a.clientId,
      clientName: a.clientName,
      reason: "Completed appointment, charting needed.",
      date: a.startedAt,
      href: `${clientHref(a.clientId)}/sessions/new?appointment_id=${a.appointmentId}`,
      actionLabel: "Chart appointment",
      chip: "Charting needed",
      sessionId: null,
      appointmentId: a.appointmentId,
    });
  }

  for (const s of input.sessions) {
    const sessionHref = `${clientHref(s.clientId)}/sessions/${s.sessionId}`;
    if (s.chartOpen) {
      candidates.push({
        id: `chart_open:${s.sessionId}`,
        type: "chart_open",
        priority: 2,
        clientId: s.clientId,
        clientName: s.clientName,
        reason: "Treatment is charted but the chart is not finished.",
        date: s.startedAt,
        href: sessionHref,
        actionLabel: "Finish chart",
        chip: "Chart open",
        sessionId: s.sessionId,
        appointmentId: null,
      });
    }
    if (s.hasTreatmentArea && !s.aftercareMarked) {
      candidates.push({
        id: `aftercare:${s.sessionId}`,
        type: "aftercare",
        priority: 2,
        clientId: s.clientId,
        clientName: s.clientName,
        reason: "Aftercare/risks not marked on the recorded session.",
        date: s.startedAt,
        href: sessionHref,
        actionLabel: "Review session",
        chip: "Aftercare not marked",
        sessionId: s.sessionId,
        appointmentId: null,
      });
    }
    if (s.hasTreatmentArea && s.probeLotMissing) {
      candidates.push({
        id: `probe_lot:${s.sessionId}`,
        type: "probe_lot",
        priority: 3,
        clientId: s.clientId,
        clientName: s.clientName,
        reason: "Probe lot missing from a recorded treatment area.",
        date: s.startedAt,
        href: sessionHref,
        actionLabel: "Review session",
        chip: "Probe lot missing",
        sessionId: s.sessionId,
        appointmentId: null,
      });
    }
  }

  for (const i of input.incompleteIntakes) {
    candidates.push({
      id: `intake:${i.clientId}`,
      type: "intake",
      priority: 4,
      clientId: i.clientId,
      clientName: i.clientName,
      reason: "Intake started but not submitted.",
      date: null,
      href: clientHref(i.clientId),
      actionLabel: "Open client",
      chip: "Intake incomplete",
      sessionId: null,
      appointmentId: null,
    });
  }

  const ordered = candidates
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      if (a.item.priority !== b.item.priority) {
        return a.item.priority - b.item.priority;
      }
      const byDate = newerFirst(a.item.date, b.item.date);
      return byDate !== 0 ? byDate : a.index - b.index;
    })
    .map(({ item }) => item);

  const seen = new Set<string>();
  const deduped: MissingRecordItem[] = [];
  for (const item of ordered) {
    const key = `${item.clientId}:${item.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }

  return {
    items: deduped.slice(0, limit),
    allItems: ordered.slice(0, limit),
    allTotal: ordered.length,
    hasItems: deduped.length > 0,
    totalFound: deduped.length,
  };
}

export const CHART_OPEN_GRACE_MS = 4 * 60 * 60 * 1000;

export function chartIsOpen(
  row: { started_at: string; chart_completed_at: string | null; chart_completion_tracked: boolean | null },
  hasTreatmentArea: boolean,
  nowMs: number,
): boolean {
  if (!row.chart_completion_tracked || row.chart_completed_at !== null || !hasTreatmentArea) return false;
  const started = Date.parse(row.started_at);
  return Number.isFinite(started) && started + CHART_OPEN_GRACE_MS <= nowMs;
}

const SESSION_SCAN_CAP = 120;
const COMPLETED_APPT_CAP = 100;
const COMPLETED_WINDOW_DAYS = 30;

type LinkedClient = { id: string; name: string; preferred_name?: string | null; archived_at: string | null };
type ScanClient = LinkedClient & { latest: Array<{ status: string; created_at: string }> };

type SessionScanRow = {
  modality: "laser" | "electrolysis";
  laser_entries: Array<{ deleted_at: string | null }> | null;
  id: string;
  client_id: string;
  started_at: string;
  aftercare_and_risks_explained_at: string | null;
  chart_completed_at: string | null;
  chart_completion_tracked: boolean | null;
  session_blocks: Array<{ probe_lot_number: string | null }>;
  client: ScanClient | ScanClient[] | null;
};

function joinedClient<T extends LinkedClient>(raw: T | T[] | null): T | null {
  return Array.isArray(raw) ? raw[0] ?? null : raw;
}

export async function getMissingRecordsAssistant(
  studioId: string,
  nowUtcIso: string,
  options: { limit?: number; practitionerId?: string | null } = {},
): Promise<MissingRecordsAssistant> {
  const supabase = await createClient();
  const practitionerId = options.practitionerId ?? null;
  const mine = <Q,>(q: Q): Q =>
    practitionerId ? (q as unknown as { eq(column: string, value: string): Q }).eq("practitioner_id", practitionerId) : q;

  const windowStartIso = new Date(
    Date.parse(nowUtcIso) - COMPLETED_WINDOW_DAYS * 86_400_000,
  ).toISOString();

  const loadSessionScan = async () => {
    const { data: sessRows, error: sessError } = await readWithPreferredName((withPreferred) =>
      mine(
        supabase
          .from("sessions")
          .select(
            `id, client_id, started_at, aftercare_and_risks_explained_at, chart_completed_at, chart_completion_tracked, modality, laser_entries(deleted_at), session_blocks(probe_lot_number), client:clients(id, name, ${preferredNameColumn(withPreferred)}archived_at, latest:client_intake_forms(status, created_at))`,
          )
          .eq("studio_id", studioId),
      )
        .is("deleted_at", null)
        .eq("session_blocks.studio_id", studioId)
        .is("session_blocks.deleted_at", null)
        .eq("client.latest.studio_id", studioId)
        .is("client.latest.deleted_at", null)
        .order("created_at", { ascending: false, referencedTable: "client.latest" })
        .limit(1, { referencedTable: "client.latest" })
        .order("started_at", { ascending: false })
        .limit(SESSION_SCAN_CAP),
    );
    if (sessError) throw new Error("Failed to load missing records");

    const sessions = ((sessRows ?? []) as unknown as SessionScanRow[])
      .map((r) => ({ row: r, client: joinedClient(r.client) }))
      .filter((s) => s.client && !s.client.archived_at);
    const incomplete = new Map<string, string>();
    for (const { row, client } of sessions) {
      if (!Array.isArray(row.session_blocks) || !Array.isArray(client?.latest)) {
        throw new Error("Failed to load missing records");
      }
      const latest = client.latest[0];
      if (latest?.status === "in_progress") incomplete.set(row.client_id, latest.created_at);
    }
    const incompleteIntakeClientIds = [...incomplete]
      .sort((a, b) => newerFirst(a[1], b[1]))
      .map(([clientId]) => clientId);
    return { sessions, incompleteIntakeClientIds };
  };

  type CompletedApptRow = {
    charted: { id: string }[] | { id: string } | null;
    id: string;
    client_id: string;
    starts_at: string;
    client: LinkedClient | LinkedClient[] | null;
  };
  const loadCompleted = async () => {
    const { data: apptRows, error: apptError } = await readWithPreferredName((withPreferred) =>
      mine(
        supabase
          .from("appointments")
          .select(`id, client_id, starts_at, client:clients(id, name, ${preferredNameColumn(withPreferred)}archived_at), charted:sessions!left(id, session_blocks!inner(session_id))`)
          .eq("studio_id", studioId),
      )
        .eq("status", "completed")
        .eq("charted.studio_id", studioId)
        .is("charted.deleted_at", null)
        .limit(1, { referencedTable: "charted" })
        .limit(1, { referencedTable: "charted.session_blocks" })
        .gte("starts_at", windowStartIso)
        .lte("starts_at", nowUtcIso)
        .order("starts_at", { ascending: false })
        .limit(COMPLETED_APPT_CAP),
    );
    if (apptError) throw new Error("Failed to load missing records");
    const completedAppts = ((apptRows ?? []) as unknown as CompletedApptRow[])
      .map((r) => ({ row: r, client: joinedClient(r.client) }))
      .filter((a) => a.client && !a.client.archived_at);
    return completedAppts.filter(({ row }) => {
      if (row.charted === undefined) throw new Error("Failed to load missing records");
      return Array.isArray(row.charted) ? row.charted.length === 0 : row.charted === null;
    });
  };

  type OpenApptRow = {
    id: string;
    client_id: string;
    starts_at: string;
    client: LinkedClient | LinkedClient[] | null;
    sessions: Array<{ id: string }> | { id: string } | null;
  };
  const loadUnfinished = async () => {
    const { data: openRows, error: openError } = await readWithPreferredName((withPreferred) =>
      mine(
        supabase
          .from("appointments")
          .select(
            `id, client_id, starts_at, ends_at, status, client:clients(id, name, ${preferredNameColumn(withPreferred)}archived_at), sessions(id, studio_id, deleted_at)`,
          )
          .eq("studio_id", studioId),
      )
        .eq("status", "confirmed")
        .gte("starts_at", windowStartIso)
        .lte("ends_at", nowUtcIso)
        .eq("sessions.studio_id", studioId)
        .is("sessions.deleted_at", null)
        .order("ends_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(COMPLETED_APPT_CAP),
    );
    if (openError) throw new Error("Failed to load missing records");
    const unfinishedAppointments: UnfinishedAppointment[] = [];
    for (const appt of (openRows ?? []) as unknown as OpenApptRow[]) {
      const sess = Array.isArray(appt.sessions) ? (appt.sessions[0] ?? null) : appt.sessions;
      const client = joinedClient(appt.client);
      if (!client || client.archived_at) continue;
      unfinishedAppointments.push({
        appointmentId: appt.id,
        sessionId: sess?.id ?? null,
        clientId: appt.client_id,
        clientName: clientDisplayName(client),
        startedAt: appt.starts_at,
      });
    }
    return unfinishedAppointments;
  };

  const [
    { sessions, incompleteIntakeClientIds },
    uncharted,
    unfinishedAppointments,
  ] = await Promise.all([loadSessionScan(), loadCompleted(), loadUnfinished()]);

  const unchartedAppointments: UnchartedAppointment[] = uncharted
    .map((a) => ({
      appointmentId: a.row.id,
      clientId: a.row.client_id,
      clientName: a.client ? clientDisplayName(a.client) : "Client",
      startedAt: a.row.starts_at,
    }));

  const recordedSessions: RecordedSession[] = sessions.map((s) => {
    const blocks = s.row.modality === "laser" ? [] : s.row.session_blocks;
    const hasTreatmentArea = s.row.modality === "laser"
      ? s.row.laser_entries?.some(entry => entry.deleted_at === null) === true
      : blocks.length > 0;
    const lotsMissing = blocks.filter((b) => !b.probe_lot_number?.trim()).length;
    return {
      sessionId: s.row.id,
      clientId: s.row.client_id,
      clientName: s.client ? clientDisplayName(s.client) : "Client",
      startedAt: s.row.started_at,
      hasTreatmentArea,
      aftercareMarked: s.row.aftercare_and_risks_explained_at != null,
      probeLotMissing: blocks.length > 0 && lotsMissing > 0,
      chartOpen: chartIsOpen(s.row, hasTreatmentArea, Date.parse(nowUtcIso)),
    };
  });

  const nameByClient = new Map<string, string>();
  for (const s of sessions) {
    if (s.client) nameByClient.set(s.row.client_id, clientDisplayName(s.client));
  }
  const incompleteIntakes: IncompleteIntake[] = incompleteIntakeClientIds.map((clientId) => ({
    clientId,
    clientName: nameByClient.get(clientId) ?? "Client",
  }));

  return buildMissingRecordsAssistant({
    unchartedAppointments,
    unfinishedAppointments,
    sessions: recordedSessions,
    incompleteIntakes,
    limit: options.limit,
  });
}
