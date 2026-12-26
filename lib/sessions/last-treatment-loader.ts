import "server-only";
import { createClient } from "@/lib/supabase/server";
import {
  chartedSessionCandidates,
  groupBlocksBySession,
  pickNewestChartedSession,
  DEFAULT_CHARTED_SESSION_LIMIT,
  type ChartedSessionCandidate,
} from "@/lib/sessions/charted-session";
import type {
  PointOfCareBlock,
  PointOfCareEntry,
} from "@/lib/sessions/point-of-care-memory";
import type {
  PrepLaserEntry,
  PrepNarrativeItem,
} from "@/lib/sessions/appointment-prep-memory";
import type { BlockArea } from "@/lib/sessions/block-areas";
import { dbErrorCode } from "@/lib/logging/error-class";
import { mayBeTruncated } from "@/lib/supabase/row-cap";
import { readInChunks } from "@/lib/dashboard/in-chunks";

const MAX_BATCH_CANDIDATE_ROWS = 600;

export const BLOCK_COLUMNS =
  "id, session_id, sort_order, block_name, primary_area, side, custom_area_detail, " +
  "mode, apilus_modality, energy_level, minutes_performed, machine_frequency, " +
  "probe_label, probe_type, probe_size, probe_lot_number, probe_lot_confirmed, " +
  "probe_key, probe_inventory_item_id, " +
  "studio_machine_id, machine_profile_id, machine_mode_key, " +
  "numbing_status, numbing_notes, tolerance_rating, reaction_type, reaction_notes, " +
  "caution_for_next_session, caution_note, " +
  "structured_areas:session_block_areas(id, area, laterality, display_order, created_at)";

type RawArea = {
  id: string;
  area: string;
  laterality: BlockArea["laterality"];
  display_order: number | null;
  created_at: string | null;
};

type RawBlock = Omit<PointOfCareBlock, "structured_areas" | "entries"> & {
  session_id: string;
  deleted_at?: string | null;
  structured_areas?: RawArea[] | null;
};

export type SessionWithLoadedEntries = ChartedSessionCandidate & {
  modality: string;
  next_session_note?: string | null;
  electrolysis_entries?: ReadonlyArray<
    PointOfCareEntry & { block_id?: string | null }
  > | null;
};

export type LastChartedTreatment<T extends SessionWithLoadedEntries> = {
  session: T;
  blocks: PointOfCareBlock[];
  supersededByEmptySession: boolean;
};

export type { PrepNarrativeItem };

function orderAreas(rows: ReadonlyArray<RawArea>): BlockArea[] {
  return [...rows]
    .sort((a, b) => {
      const ao = a.display_order ?? 0;
      const bo = b.display_order ?? 0;
      if (ao !== bo) return ao - bo;
      const ac = a.created_at ?? "";
      const bc = b.created_at ?? "";
      if (ac !== bc) return ac < bc ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map((r) => ({ area: r.area, laterality: r.laterality }));
}

function newestPlanOf<T extends SessionWithLoadedEntries>(
  candidates: ReadonlyArray<T>,
): PrepNarrativeItem | null {
  for (const c of candidates) {
    const text = c.next_session_note?.trim();
    if (text) {
      return { sessionId: c.id, startedAt: c.started_at, text };
    }
  }
  return null;
}

function newestLegacyNotesOf<T extends SessionWithLoadedEntries>(
  candidates: ReadonlyArray<T>,
): PrepNarrativeItem | null {
  const newest = candidates[0];
  if (!newest) return null;
  const text = (newest as { session_notes?: string | null }).session_notes?.trim();
  if (!text) return null;
  return { sessionId: newest.id, startedAt: newest.started_at, text };
}

export async function loadLastChartedTreatment<
  T extends SessionWithLoadedEntries,
>(input: {
  studioId: string;
  sessions: ReadonlyArray<T>;
  before?: string | null;
  excludeSessionId?: string | null;
  limit?: number;
}): Promise<{ treatment: LastChartedTreatment<T> | null; unavailable: boolean }> {
  const candidates = chartedSessionCandidates(input.sessions, {
    before: input.before,
    excludeSessionId: input.excludeSessionId,
    limit: input.limit,
  });
  const outcome = await selectFromCandidates(input.studioId, candidates);
  return {
    treatment: outcome.status === "selected" ? outcome.treatment : null,
    unavailable: outcome.status === "unavailable",
  };
}

type SelectOutcome<T extends SessionWithLoadedEntries> =
  | { status: "selected"; treatment: LastChartedTreatment<T> }
  | { status: "none" }
  | { status: "unavailable" };

async function selectFromCandidates<T extends SessionWithLoadedEntries>(
  studioId: string,
  candidates: ReadonlyArray<T>,
): Promise<SelectOutcome<T>> {
  if (candidates.length === 0) return { status: "none" };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("session_blocks")
    .select(BLOCK_COLUMNS)
    .eq("studio_id", studioId)
    .in(
      "session_id",
      candidates.map((s) => s.id),
    )
    .is("deleted_at", null)
    .order("sort_order", { ascending: true });

  if (error) {
    console.error(
      JSON.stringify({
        event: "last_charted_treatment_blocks_read_failed",
        code: typeof error.code === "string" ? dbErrorCode(error) : null,
        studio_id: studioId,
        candidate_count: candidates.length,
        at: new Date().toISOString(),
      }),
    );
    return { status: "unavailable" };
  }

  if (mayBeTruncated((data ?? []).length)) {
    console.error(
      JSON.stringify({
        event: "last_charted_treatment_blocks_row_cap_reached",
        code: null,
        studio_id: studioId,
        candidate_count: candidates.length,
        at: new Date().toISOString(),
      }),
    );
    return { status: "unavailable" };
  }
  const rows = (data ?? []) as unknown as RawBlock[];
  const bySession = groupBlocksBySession(rows);
  const selected = pickNewestChartedSession(candidates, bySession);
  if (!selected) return { status: "none" };

  const entriesByBlock = new Map<string, PointOfCareEntry[]>();
  for (const entry of selected.electrolysis_entries ?? []) {
    if (entry.deleted_at != null) continue;
    const blockId = entry.block_id;
    if (!blockId) continue;
    const bucket = entriesByBlock.get(blockId);
    if (bucket) bucket.push(entry);
    else entriesByBlock.set(blockId, [entry]);
  }

  const blocks: PointOfCareBlock[] = (bySession.get(selected.id) ?? []).map(
    (b) => ({
      ...b,
      structured_areas: orderAreas(b.structured_areas ?? []),
      entries: entriesByBlock.get(b.id) ?? [],
    }),
  );

  return {
    status: "selected",
    treatment: {
      session: selected,
      blocks,
      supersededByEmptySession: candidates[0]?.id !== selected.id,
    },
  };
}

export const PREP_ENTRY_COLUMNS =
  "id, block_id, area, created_at, deleted_at, mode, hairs_treated, observation_chips, " +
  "comments, thermolysis_intensity_percent, thermolysis_duration_seconds, " +
  "galvanic_ma, galvanic_duration_seconds, units_of_lye, pulse_count, " +
  "pulse_delay_seconds";

export const PREP_SESSION_COLUMNS =
  "id, client_id, started_at, modality, record_status, deleted_at, appointment_id, " +
  "session_notes, next_session_note, " +
  `electrolysis_entries(${PREP_ENTRY_COLUMNS}), ` +
  "laser_entries(id, deleted_at, zone, observation_notes)";

export type AppointmentPrepSession = SessionWithLoadedEntries & {
  session_notes?: string | null;
  appointment_id?: string | null;
  laser_entries?: ReadonlyArray<PrepLaserEntry> | null;
};

export type AppointmentPrepLoad = {
  treatment: LastChartedTreatment<AppointmentPrepSession> | null;
  unavailable: boolean;
  narrative: {
    plan: PrepNarrativeItem | null;
    legacySessionNotes: PrepNarrativeItem | null;
    latestVisit?: { id: string; at: string } | null;
  };
};

export async function loadLastChartedTreatmentForClient(input: {
  studioId: string;
  clientId: string;
  before?: string | null;
  excludeAppointmentId?: string | null;
  excludeSessionId?: string | null;
  limit?: number;
}): Promise<AppointmentPrepLoad> {
  const limit = Math.max(1, input.limit ?? DEFAULT_CHARTED_SESSION_LIMIT);
  const supabase = await createClient();

  let query = supabase
    .from("sessions")
    .select(PREP_SESSION_COLUMNS)
    .eq("studio_id", input.studioId)
    .eq("client_id", input.clientId)
    .is("deleted_at", null);
  if (input.before) query = query.lt("started_at", input.before);
  const { data, error } = await query
    .order("started_at", { ascending: false })
    .limit(limit);

  if (error) {
    console.error(
      JSON.stringify({
        event: "appointment_prep_sessions_read_failed",
        code: typeof error.code === "string" ? dbErrorCode(error) : null,
        studio_id: input.studioId,
        candidate_count: 0,
        at: new Date().toISOString(),
      }),
    );
    return {
      treatment: null,
      unavailable: true,
      narrative: { plan: null, legacySessionNotes: null },
    };
  }

  const rows = (data ?? []) as unknown as AppointmentPrepSession[];
  const truncated = rows.length >= limit;

  const candidates = chartedSessionCandidates(rows, {
    before: input.before,
    excludeSessionId: input.excludeSessionId,
    excludeAppointmentId: input.excludeAppointmentId,
    limit,
  });
  const narrative = {
    plan: newestPlanOf(candidates),
    legacySessionNotes: newestLegacyNotesOf(candidates),
    latestVisit: candidates[0] ? { id: candidates[0].id, at: candidates[0].started_at } : null,
  };

  const outcome = await selectFromCandidates(input.studioId, candidates);
  switch (outcome.status) {
    case "selected":
      return { treatment: outcome.treatment, unavailable: false, narrative };
    case "none":
      return { treatment: null, unavailable: truncated, narrative };
    case "unavailable":
      return { treatment: null, unavailable: true, narrative };
  }
}

export type PrepMemoryRequest = {
  requestKey: string;
  clientId: string;
  before?: string | null;
  excludeAppointmentId?: string | null;
};

export async function loadLastChartedTreatmentsForClients(input: {
  studioId: string;
  requests: ReadonlyArray<PrepMemoryRequest>;
  limitPerClient?: number;
}): Promise<Map<string, AppointmentPrepLoad>> {
  const out = new Map<string, AppointmentPrepLoad>();
  const requests = input.requests.filter((r) => Boolean(r.clientId) && Boolean(r.requestKey));
  if (requests.length === 0) return out;

  const perClient = Math.max(1, input.limitPerClient ?? DEFAULT_CHARTED_SESSION_LIMIT);
  const clientIds = [...new Set(requests.map((r) => r.clientId))];
  const clientCount = clientIds.length;

  const bounds = requests.map((r) => r.before).filter((b): b is string => Boolean(b));
  const loosestBefore =
    bounds.length === requests.length && bounds.length > 0
      ? bounds.reduce((a, b) => (a > b ? a : b))
      : null;

  const budget = Math.min(perClient * clientIds.length, MAX_BATCH_CANDIDATE_ROWS);

  const supabase = await createClient();
  let query = supabase
    .from("sessions")
    .select(PREP_SESSION_COLUMNS)
    .eq("studio_id", input.studioId)
    .in("client_id", clientIds)
    .is("deleted_at", null);
  if (loosestBefore) query = query.lt("started_at", loosestBefore);
  const { data, error } = await query
    .order("started_at", { ascending: false })
    .limit(budget);

  if (error) {
    console.error(
      JSON.stringify({
        event: "appointment_prep_sessions_batch_read_failed",
        code: typeof error.code === "string" ? dbErrorCode(error) : null,
        studio_id: input.studioId,
        client_count: clientCount,
        at: new Date().toISOString(),
      }),
    );
    for (const r of requests) {
      out.set(r.requestKey, {
        treatment: null,
        unavailable: true,
        narrative: { plan: null, legacySessionNotes: null },
      });
    }
    return out;
  }

  const rows = (data ?? []) as unknown as AppointmentPrepSession[];
  const truncated = rows.length >= budget;

  const byClient = new Map<string, AppointmentPrepSession[]>();
  for (const row of rows) {
    const cid = (row as { client_id?: string | null }).client_id;
    if (!cid) continue;
    const bucket = byClient.get(cid);
    if (bucket) bucket.push(row);
    else byClient.set(cid, [row]);
  }

  const candidatesByRequest = new Map<string, AppointmentPrepSession[]>();
  for (const r of requests) {
    candidatesByRequest.set(
      r.requestKey,
      chartedSessionCandidates(byClient.get(r.clientId) ?? [], {
        before: r.before,
        excludeAppointmentId: r.excludeAppointmentId,
        limit: perClient,
      }),
    );
  }

  const allCandidateIds = [
    ...new Set([...candidatesByRequest.values()].flat().map((c) => c.id)),
  ];
  let blocksBySession = new Map<string, RawBlock[]>();
  let blocksUnavailable = false;
  if (allCandidateIds.length > 0) {
    let blockError = null as { code?: unknown } | null;
    const blockRead = await readInChunks<RawBlock>(allCandidateIds, async (chunk) => {
      const res = await supabase
        .from("session_blocks")
        .select(BLOCK_COLUMNS)
        .eq("studio_id", input.studioId)
        .in("session_id", chunk)
        .is("deleted_at", null)
        .order("sort_order", { ascending: true });
      if (res.error && !blockError) blockError = res.error as { code?: unknown };
      return {
        data: (res.data ?? null) as unknown as RawBlock[] | null,
        error: res.error ? dbErrorCode(res.error) : null,
      };
    });
    if (blockError) {
      console.error(
        JSON.stringify({
          event: "appointment_prep_blocks_batch_read_failed",
          code: typeof blockError.code === "string" ? dbErrorCode(blockError) : null,
          studio_id: input.studioId,
          candidate_count: allCandidateIds.length,
          at: new Date().toISOString(),
        }),
      );
      blocksUnavailable = true;
    } else if (!blockRead.ok) {
      console.error(
        JSON.stringify({
          event: "appointment_prep_blocks_batch_row_cap_reached",
          code: null,
          studio_id: input.studioId,
          candidate_count: allCandidateIds.length,
          at: new Date().toISOString(),
        }),
      );
      blocksUnavailable = true;
    } else {
      blocksBySession = groupBlocksBySession(
        blockRead.rows.sort(
          (a, b) => (a.sort_order ?? Number.POSITIVE_INFINITY) - (b.sort_order ?? Number.POSITIVE_INFINITY),
        ),
      );
    }
  }

  for (const r of requests) {
    const candidates = candidatesByRequest.get(r.requestKey) ?? [];
    const narrative = {
      plan: newestPlanOf(candidates),
      legacySessionNotes: newestLegacyNotesOf(candidates),
      latestVisit: candidates[0] ? { id: candidates[0].id, at: candidates[0].started_at } : null,
    };

    if (blocksUnavailable) {
      out.set(r.requestKey, { treatment: null, unavailable: true, narrative });
      continue;
    }
    if (candidates.length === 0) {
      out.set(r.requestKey, { treatment: null, unavailable: truncated, narrative });
      continue;
    }

    const selected = pickNewestChartedSession(candidates, blocksBySession);
    if (!selected) {
      out.set(r.requestKey, { treatment: null, unavailable: truncated, narrative });
      continue;
    }

    const entriesByBlock = new Map<string, PointOfCareEntry[]>();
    for (const entry of selected.electrolysis_entries ?? []) {
      if (entry.deleted_at != null) continue;
      const blockId = entry.block_id;
      if (!blockId) continue;
      const bucket = entriesByBlock.get(blockId);
      if (bucket) bucket.push(entry);
      else entriesByBlock.set(blockId, [entry]);
    }
    const blocks: PointOfCareBlock[] = (blocksBySession.get(selected.id) ?? []).map(
      (b) => ({
        ...b,
        structured_areas: orderAreas(b.structured_areas ?? []),
        entries: entriesByBlock.get(b.id) ?? [],
      }),
    );

    out.set(r.requestKey, {
      treatment: {
        session: selected,
        blocks,
        supersededByEmptySession: candidates[0]?.id !== selected.id,
      },
      unavailable: false,
      narrative,
    });
  }

  return out;
}
