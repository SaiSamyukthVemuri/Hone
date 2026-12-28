import { createClient } from "@/lib/supabase/server";
import {
  buildLastSessionSummary,
  pickLastTreatment,
  pickNewestNonVoidSession,
  pickPreClientWatchPlanSource,
  type ClinicalSummaryBlock,
} from "@/lib/sessions/clinical-summary";
import { NO_MEMORY_SOURCES, type MemorySources } from "@/lib/dashboard/memory-source-labels";
import { buildTreatmentIntelligence } from "@/lib/sessions/treatment-intelligence";
import {
  buildBeforeToday,
  type BeforeToday,
} from "@/lib/sessions/before-today";
import type { SessionBlockArea } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";
import { mayBeTruncated } from "@/lib/supabase/row-cap";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { getSessionBlockAreasByBlockIds } from "@/lib/supabase/queries";

export type BeforeTodayPreview = {
  unavailable: boolean;
  hasHistory: boolean;
  rememberLine: string | null;
  setupLine: string | null;
  recordsLine: string;
  nextVisitNote: string | null;
  cautionNote: string | null;
  cautionNotes: string[];
  reminders: string[];
  sources?: MemorySources;
};

export function compactBeforeToday(briefing: BeforeToday): BeforeTodayPreview {
  if (briefing.unavailable) {
    return {
      unavailable: true,
      hasHistory: false,
      rememberLine: null,
      setupLine: null,
      recordsLine: "",
      nextVisitNote: null,
      cautionNote: null,
      cautionNotes: [],
      reminders: [...briefing.reminders],
    };
  }
  if (!briefing.hasHistory) {
    return {
      unavailable: false,
      hasHistory: false,
      rememberLine: null,
      setupLine: null,
      recordsLine: "",
      nextVisitNote: null,
      cautionNote: null,
      cautionNotes: [],
      reminders: [],
    };
  }
  const remember =
    briefing.remember.watchLines[0] ?? briefing.remember.plan ?? null;
  const n = briefing.reminders.length;
  return {
    unavailable: false,
    hasHistory: true,
    rememberLine: remember,
    setupLine: briefing.latestSetupLine,
    recordsLine:
      n === 0
        ? "Records look complete."
        : `Records: ${n} ${n === 1 ? "reminder" : "reminders"}`,
    nextVisitNote: briefing.remember.plan,
    cautionNote: briefing.remember.watchLines[0] ?? null,
    cautionNotes: [...briefing.remember.watchLines],
    reminders: [...briefing.reminders],
  };
}

type SessionRow = {
  id: string;
  client_id: string;
  started_at: string;
  record_status: string | null;
  next_session_note: string | null;
  aftercare_and_risks_explained_at: string | null;
  modality: string;
  appointment_id: string | null;
  electrolysis_entries: Array<{
    hairs_treated: number | null;
    deleted_at: string | null;
  }> | null;
  laser_entries: Array<{ id: string; deleted_at: string | null }> | null;
};

type BlockRow = ClinicalSummaryBlock & {
  id: string;
  session_id: string;
  machine_frequency: string | null;
  probe_lot_number: string | null;
  electrolysis_entries?:
    | Array<{ observation_chips: unknown; deleted_at: string | null }>
    | null;
};

type ReadOutcome = { rows: unknown[]; failed: boolean };

const NOT_ISSUED: ReadOutcome = { rows: [], failed: false };

function logReadFailure(
  event: string,
  studioId: string,
  code: unknown,
  scopeCount: number,
): void {
  console.error(
    JSON.stringify({
      event,
      code: typeof code === "string" ? code : null,
      studio_id: studioId,
      scope_count: scopeCount,
      at: new Date().toISOString(),
    }),
  );
}

async function readRows(
  event: string,
  studioId: string,
  scopeCount: number,
  run: () => PromiseLike<{ data: unknown; error: { code?: unknown } | null }>,
): Promise<ReadOutcome> {
  try {
    const { data, error } = await run();
    if (error) {
      logReadFailure(event, studioId, dbErrorCode(error), scopeCount);
      return { rows: [], failed: true };
    }
    const rows = Array.isArray(data) ? data : [];
    if (mayBeTruncated(rows.length)) {
      logReadFailure(`${event.replace(/_failed$/, "")}_row_cap_reached`, studioId, null, scopeCount);
      return { rows: [], failed: true };
    }
    return { rows, failed: false };
  } catch {
    logReadFailure(event, studioId, null, scopeCount);
    return { rows: [], failed: true };
  }
}

async function readRowsInChunks(
  event: string,
  studioId: string,
  ids: readonly string[],
  run: (chunk: string[]) => PromiseLike<{ data: unknown; error: { code?: unknown } | null }>,
): Promise<ReadOutcome> {
  let firstError = null as { code?: unknown } | null;
  try {
    const read = await readInChunks<unknown>(ids, async (chunk) => {
      const { data, error } = await run(chunk);
      if (error && !firstError) firstError = error;
      return { data: Array.isArray(data) ? data : null, error: error ? dbErrorCode(error) : null };
    });
    if (read.ok) return { rows: read.rows, failed: false };
    if (firstError) {
      logReadFailure(event, studioId, dbErrorCode(firstError), ids.length);
    } else {
      logReadFailure(`${event.replace(/_failed$/, "")}_row_cap_reached`, studioId, null, ids.length);
    }
    return { rows: [], failed: true };
  } catch {
    logReadFailure(event, studioId, null, ids.length);
    return { rows: [], failed: true };
  }
}

const SESSION_WINDOW = 400;

export type RosterVisit = {
  clientId: string;
  appointmentId: string;
  startsAt: string;
};

export async function getBeforeTodayPreviews(
  studioId: string,
  clientIds: ReadonlyArray<string>,
  visits: ReadonlyArray<RosterVisit>,
): Promise<Map<string, BeforeTodayPreview>> {
  const out = new Map<string, BeforeTodayPreview>();
  const ids = [...new Set(clientIds)].filter(Boolean);
  if (ids.length === 0) return out;

  const supabase = await createClient();
  const clientsReadPromise = readRows(
    "before_today_previews_clients_read_failed",
    studioId,
    ids.length,
    () =>
      supabase
        .from("clients")
        .select("id, date_of_birth, phone, address")
        .eq("studio_id", studioId)
        .in("id", ids),
  );
  const sessionsRead = await readRows(
    "before_today_previews_sessions_read_failed",
    studioId,
    ids.length,
    () =>
      supabase
        .from("sessions")
        .select(
          "id, client_id, started_at, record_status, next_session_note, aftercare_and_risks_explained_at, modality, appointment_id, electrolysis_entries(hairs_treated, deleted_at), laser_entries(id, deleted_at)",
        )
        .eq("studio_id", studioId)
        .in("client_id", ids)
        .is("deleted_at", null)
        .order("started_at", { ascending: false })
        .limit(SESSION_WINDOW),
  );
  const sessions = sessionsRead.rows as SessionRow[];

  const sessionIds = sessions.map((s) => s.id);
  const blocksRead =
    sessionIds.length > 0
      ? await readRowsInChunks(
          "before_today_previews_blocks_read_failed",
          studioId,
          sessionIds,
          (chunk) =>
            supabase
              .from("session_blocks")
              .select(
                "id, session_id, sort_order, block_name, primary_area, side, custom_area_detail, mode, apilus_modality, energy_level, minutes_performed, probe_label, probe_lot_number, machine_frequency, tolerance_rating, reaction_type, reaction_notes, caution_for_next_session, caution_note, electrolysis_entries(observation_chips, deleted_at)",
              )
              .eq("studio_id", studioId)
              .in("session_id", chunk)
              .is("deleted_at", null)
              .order("sort_order", { ascending: true }),
        )
      : NOT_ISSUED;
  // global sort_order order (Postgres ascending puts nulls last).
  const blocks = (blocksRead.rows as BlockRow[]).sort(
    (a, b) =>
      (a.sort_order ?? Number.POSITIVE_INFINITY) - (b.sort_order ?? Number.POSITIVE_INFINITY),
  );

  let areasFailed = false;
  if (blocks.length > 0) {
    let areasByBlock: Map<string, SessionBlockArea[]> | null = null;
    try {
      areasByBlock = await getSessionBlockAreasByBlockIds(
        blocks.map((b) => b.id),
        studioId,
      );
    } catch {
      logReadFailure(
        "before_today_previews_block_areas_read_failed",
        studioId,
        null,
        blocks.length,
      );
      areasFailed = true;
    }
    if (areasByBlock) {
      for (const block of blocks) {
        block.structured_areas = areasByBlock.get(block.id) ?? [];
      }
    }
  }

  const clientsRead = await clientsReadPromise;
  const clinicalUnavailable =
    sessionsRead.failed || blocksRead.failed || areasFailed;
  const clientRecordUnavailable = clientsRead.failed;

  const clientFields = new Map(
    (clientsRead.rows as Array<{
      id: string;
      date_of_birth: string | null;
      phone: string | null;
      address: string | null;
    }>).map((c) => [c.id, c]),
  );

  const sessionsByClient = new Map<string, SessionRow[]>();
  for (const s of sessions) {
    const list = sessionsByClient.get(s.client_id) ?? [];
    list.push(s);
    sessionsByClient.set(s.client_id, list);
  }
  const blocksBySession = new Map<string, BlockRow[]>();
  for (const b of blocks) {
    const list = blocksBySession.get(b.session_id) ?? [];
    list.push(b);
    blocksBySession.set(b.session_id, list);
  }

  type Target = { key: string; clientId: string; visit: RosterVisit | null };
  const targets: Target[] = [];
  const clientsWithVisits = new Set(visits.map((v) => v.clientId));
  for (const v of visits) {
    targets.push({ key: v.appointmentId, clientId: v.clientId, visit: v });
  }
  for (const clientId of ids) {
    if (!clientsWithVisits.has(clientId)) {
      targets.push({ key: clientId, clientId, visit: null });
    }
  }
  const windowFull = sessions.length >= SESSION_WINDOW;

  for (const { key, clientId, visit } of targets) {
    const boundary = visit ? new Date(visit.startsAt).getTime() : undefined;
    const clientSessions = (sessionsByClient.get(clientId) ?? [])
      .filter(
        (s) =>
          !(visit && s.appointment_id === visit.appointmentId) &&
          (boundary === undefined ||
            !Number.isFinite(boundary) ||
            new Date(s.started_at).getTime() < boundary),
      )
      .map((s) => ({
      ...s,
      electrolysis_entries: (s.electrolysis_entries ?? []).filter(
        (e) => !e.deleted_at,
      ),
      laser_entries: (s.laser_entries ?? []).filter((e) => !e.deleted_at),
    }));
    const clientBlockMap = new Map<string, BlockRow[]>();
    for (const s of clientSessions) {
      const list = blocksBySession.get(s.id);
      if (list) clientBlockMap.set(s.id, list);
    }
    const lastTreatment = pickLastTreatment(clientSessions, clientBlockMap);
    const watchSource = pickPreClientWatchPlanSource(
      clientSessions,
      clientBlockMap,
    );
    const watchPlan = watchSource
      ? buildLastSessionSummary({
          blocks: clientBlockMap.get(watchSource.id) ?? [],
          nextSessionNote: watchSource.next_session_note ?? null,
        })
      : null;
    const allClientBlocks = clientSessions.flatMap(
      (s) => clientBlockMap.get(s.id) ?? [],
    );
    const intelligence = buildTreatmentIntelligence({
      sessionsNewestFirst: clientSessions,
      blocks: allClientBlocks.map((b) => ({
        ...b,
        entry_hairs: [],
        observation_chips_list: (b.electrolysis_entries ?? [])
          .filter((e) => e.deleted_at == null)
          .map((e) => e.observation_chips),
      })),
    });
    const lastBlocks = lastTreatment
      ? (clientBlockMap.get(lastTreatment.id) ?? [])
      : [];
    const lastSummary = lastTreatment
      ? buildLastSessionSummary({
          blocks: lastBlocks.map((b) => ({
            ...b,
            observation_chips_list: (b.electrolysis_entries ?? [])
              .filter((e) => e.deleted_at == null)
              .map((e) => e.observation_chips),
          })),
          nextSessionNote: lastTreatment.next_session_note ?? null,
        })
      : null;
    const fields = clientFields.get(clientId);
    const briefing = buildBeforeToday({
      lastTreatment: lastTreatment
        ? {
            startedAt: lastTreatment.started_at,
            modality: lastTreatment.modality,
            areaNames: lastSummary?.areas.map((a) => a.name) ?? [],
            aftercareExplainedAt:
              lastTreatment.aftercare_and_risks_explained_at ?? null,
            blockLots: lastBlocks.map((b) => b.probe_lot_number ?? null),
            blockMinutes: lastBlocks.map((b) => b.minutes_performed ?? null),
            blockReactionNotes: lastBlocks.map(
              (b) => b.reaction_notes ?? null,
            ),
          }
        : null,
      watchPlan,
      intelligence,
      client: {
        dateOfBirth: fields?.date_of_birth ?? null,
        phone: fields?.phone ?? null,
        address: fields?.address ?? null,
      },
      clinicalUnavailable:
        clinicalUnavailable || (windowFull && !(lastTreatment && watchSource)),
      clientRecordUnavailable,
    });
    const latestVisit = pickNewestNonVoidSession(clientSessions);
    const sources: MemorySources = {
      ...NO_MEMORY_SOURCES,
      latestAt: latestVisit?.started_at ?? null,
      notes: watchSource
        ? { at: watchSource.started_at, isLatest: watchSource.id === latestVisit?.id }
        : null,
      setup:
        briefing.latestSetupLine && intelligence.areas[0]?.lastTreated
          ? {
              at: intelligence.areas[0].lastTreated,
              isLatest: intelligence.areas[0].lastTreated === latestVisit?.started_at,
            }
          : null,
    };
    out.set(key, { ...compactBeforeToday(briefing), sources });
  }
  return out;
}
