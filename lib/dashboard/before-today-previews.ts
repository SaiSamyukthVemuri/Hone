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

// PR #212: compact "Before today" previews for the Dashboard Today
// roster. The preview is a RENDERING of the exact same PR #211
// briefing pipeline the client Overview uses (pickLastTreatment ->
// pickPreClientWatchPlanSource -> buildLastSessionSummary ->
// buildTreatmentIntelligence -> buildBeforeToday), so the two can
// never disagree: if the full card says a probe lot is missing, the
// preview's reminder count includes it.
//
// Performance: FOUR batched reads for the whole roster (sessions for
// all of today's clients, their blocks, those blocks' structured
// areas, and the client record fields) -- never one query per
// appointment. Today rosters are small; reads are capped defensively.
// Read-only; recorded-history wording only.
//
// CLIN-BEFORE-TODAY-F2: all four are FAIL-CLOSED. Each one used to be
// destructured as `data` alone, so a failed read arrived as `null`,
// became `[]`, and was rendered as an ANSWER -- no watch or plan note,
// setup not recorded, treatment area not recorded, three missing-record
// chips. None of that was read; all of it looked read. See `readRows`.

export type BeforeTodayPreview = {
  // CLIN-BEFORE-TODAY-F2. Read this BEFORE `hasHistory`. True means a read
  // that feeds this preview FAILED, so every field below is unknown rather
  // than absent -- `hasHistory: false` included, which here means "we did not
  // find out" and never "this client has none". The client-record reminders
  // are the one exception: they come from a different read and survive on
  // their own outcome.
  unavailable: boolean;
  hasHistory: boolean;
  // "Remember: <watch or plan>"; null when history exists but no
  // watch/plan note was recorded.
  rememberLine: string | null;
  // "27.12 MHz · Ballet F3 · Thermolysis"; null = Not recorded.
  setupLine: string | null;
  // "Records look complete." or "Records: N reminders".
  recordsLine: string;
  // PR #241: structured passthrough facts the Daily Prep Brief needs,
  // all already computed by buildBeforeToday (no new query). The
  // Today row preview ignores these; they let the brief split the
  // "for next visit" note from the caution note and list the granular
  // missing-record reminders. nextVisitNote = the next_session_note;
  // cautionNote = the first recorded watch line.
  nextVisitNote: string | null;
  cautionNote: string | null;
  reminders: string[];
  // Where the notes and the setup came from (dates only, no ids), so the row can SAY when they are from an
  // earlier visit than the latest one. Optional: a preview built without it labels nothing.
  sources?: MemorySources;
};

// Pure: collapse a full briefing into the three preview lines. Watch
// wins over Plan (caution-like first), exactly one Remember line.
export function compactBeforeToday(briefing: BeforeToday): BeforeTodayPreview {
  // CLIN-BEFORE-TODAY-F2. `unavailable` is checked FIRST, and the order is the
  // whole point: both states reach this function as `hasHistory: false`, and
  // collapsing them loses the only difference that matters. One means no
  // treatment is recorded; the other means the read did not come back. Only
  // the first may be rendered as a clinical absence.
  if (briefing.unavailable) {
    return {
      unavailable: true,
      hasHistory: false,
      rememberLine: null,
      setupLine: null,
      recordsLine: "",
      nextVisitNote: null,
      cautionNote: null,
      // Carried through, unlike the no-history arm below. These come from the
      // CLIENTS read, which is a different query that may well have returned;
      // `buildBeforeToday` has already dropped them if it did not.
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
  // Charting unification: the block's live entries' observation_chips, for the
  // unified reaction summaries.
  electrolysis_entries?:
    | Array<{ observation_chips: unknown; deleted_at: string | null }>
    | null;
};

// CLIN-BEFORE-TODAY-F2. THE READ WRAPPER.
//
// One outcome type for every read on this path, so no caller can hold an empty
// array without also holding the answer to "did this read return?". `rows` is
// empty on failure precisely so that forgetting to consult `failed` is a
// visible bug rather than a plausible-looking absence.
type ReadOutcome = { rows: unknown[]; failed: boolean };

// A read that was never issued: nothing was asked, so there is nothing to
// distrust. Distinct from a read that was issued and failed.
const NOT_ISSUED: ReadOutcome = { rows: [], failed: false };

// CLASSIFICATION ONLY -- the convention lib/sessions/last-treatment-loader.ts
// and the client profile already use. The SQLSTATE answers the one operational
// question (permission vs. schema vs. timeout); the studio id and the row-scope
// count answer "how big, and whose".
//
// Never logged: the raw message, client ids, session ids, or any clinical
// value. `error.message` routinely echoes the failing statement, and these
// statements embed both the ids and every clinical column name in the select.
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

// Run one read and report BOTH failure channels.
//
// PostgREST returns permission, schema and statement-timeout failures on
// `error`. A dropped socket or an aborted fetch REJECTS the invocation instead
// and never sets `error` at all, so the call itself is wrapped too -- letting
// that rejection escape would take the whole dashboard down, which is a
// different defect rather than a quieter one.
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
    // FAIL CLOSED at the API row cap. The blocks and areas reads are ordered by sort_order / display_order, not
    // recency, so a result at the cap may have lost rows of ANY session, the newest included. A cut read is
    // not an answer. (The sessions read is bounded below the cap by its own limit, so it never trips this.)
    if (mayBeTruncated(rows.length)) {
      logReadFailure(`${event.replace(/_failed$/, "")}_row_cap_reached`, studioId, null, scopeCount);
      return { rows: [], failed: true };
    }
    return { rows, failed: false };
  } catch {
    // Nothing is taken from the thrown value: a driver error carries the
    // statement in its message exactly as a PostgREST error does.
    logReadFailure(event, studioId, null, scopeCount);
    return { rows: [], failed: true };
  }
}

// The same two failure channels for a read whose id list is CHUNKED
// (lib/dashboard/in-chunks.ts): one `.in()` of up to 400 session ids overran the
// gateway's ~8 KiB request line. Every chunk is its own request; ANY chunk that
// errors, rejects or reaches the row cap fails the whole read. The row cap is
// checked PER CHUNK by readInChunks: the merged total may legitimately exceed it.
async function readRowsInChunks(
  event: string,
  studioId: string,
  ids: readonly string[],
  run: (chunk: string[]) => PromiseLike<{ data: unknown; error: { code?: unknown } | null }>,
): Promise<ReadOutcome> {
  // `as`: assigned inside the chunk callback, which control-flow analysis cannot see.
  let firstError = null as { code?: unknown } | null;
  try {
    const read = await readInChunks<unknown>(ids, async (chunk) => {
      const { data, error } = await run(chunk);
      if (error && !firstError) firstError = error;
      // Only the classified code leaves the callback, never the error object.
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

// HON-10. The width of the sessions read, shared with the truncation check
// below so the two can never drift apart.
const SESSION_WINDOW = 400;

// HON-10. One booking on today's roster. The preview is "before THIS visit":
// it excludes the visit's own session and anything that starts at or after the
// visit, exactly as the prep loader beside it (`before: starts_at`,
// `excludeAppointmentId`) already does. Without it the line could quote a
// visit's own note back as the one from last time.
export type RosterVisit = {
  clientId: string;
  appointmentId: string;
  startsAt: string;
};

// Keyed by APPOINTMENT id for every client that has a visit in `visits`, and by
// client id for any other id in `clientIds`.
export async function getBeforeTodayPreviews(
  studioId: string,
  clientIds: ReadonlyArray<string>,
  visits: ReadonlyArray<RosterVisit>,
): Promise<Map<string, BeforeTodayPreview>> {
  const out = new Map<string, BeforeTodayPreview>();
  const ids = [...new Set(clientIds)].filter(Boolean);
  if (ids.length === 0) return out;

  const supabase = await createClient();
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
  // Still ONE round trip for the pair. `readRows` resolves rather than rejects,
  // so a failure on either side no longer rejects the whole `Promise.all` and
  // each outcome is read on its own below.
  const [blocksRead, clientsRead] = await Promise.all([
    sessionIds.length > 0
      ? readRowsInChunks(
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
      : Promise.resolve(NOT_ISSUED),
    readRows(
      "before_today_previews_clients_read_failed",
      studioId,
      ids.length,
      () =>
        supabase
          .from("clients")
          .select("id, date_of_birth, phone, address")
          .eq("studio_id", studioId)
          .in("id", ids),
    ),
  ]);
  // Each chunk is sorted; a stable sort of the merge restores the single read's
  // global sort_order order (Postgres ascending puts nulls last).
  const blocks = (blocksRead.rows as BlockRow[]).sort(
    (a, b) =>
      (a.sort_order ?? Number.POSITIVE_INFINITY) - (b.sort_order ?? Number.POSITIVE_INFINITY),
  );

  // Migration 0128: attach the structured area rows so every summary surface
  // (last treatment, appointment prep, before-today) shows EVERY treated area +
  // laterality, not just the legacy primary_area. One bounded, studio-scoped
  // query per chunk of the loaded block ids (getSessionBlockAreasByBlockIds:
  // chunked, studio-filtered on every chunk, all-or-nothing, row-capped), no
  // N+1, no cross-studio rows.
  let areasFailed = false;
  if (blocks.length > 0) {
    let areasByBlock: Map<string, SessionBlockArea[]> | null = null;
    try {
      areasByBlock = await getSessionBlockAreasByBlockIds(
        blocks.map((b) => b.id),
        studioId,
      );
    } catch {
      // Nothing is taken from the thrown value: its message is not a
      // classification, and a driver error can quote the statement.
      logReadFailure(
        "before_today_previews_block_areas_read_failed",
        studioId,
        null,
        blocks.length,
      );
      areasFailed = true;
    }
    // On failure `structured_areas` is left UNSET rather than assigned `[]`.
    // Unset is the field's own "not loaded" state; `[]` says "loaded, and this
    // block has none", which is the same false absence one level down.
    if (areasByBlock) {
      for (const block of blocks) {
        block.structured_areas = areasByBlock.get(block.id) ?? [];
      }
    }
  }

  // WHICH FAILURE MEANS WHAT.
  //
  // The three CLINICAL reads are one evidence set: the sessions, their blocks,
  // and those blocks' structured areas all feed the same watch/plan, setup and
  // treatment-area claims, so any one of them failing leaves all of those
  // claims unknown rather than absent.
  //
  // The clients read is deliberately NOT in that set. It carries no clinical
  // evidence, and blanking a history that WAS read because a phone number could
  // not be fetched would hide facts the practitioner is entitled to.
  const clinicalUnavailable =
    sessionsRead.failed || blocksRead.failed || areasFailed;
  // ...and the converse. The clients read is the only source of the
  // missing-from-record reminders, so when it fails every field looks blank and
  // all three chips would be invented from a row nobody read.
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
    list.push(s); // already newest-first
    sessionsByClient.set(s.client_id, list);
  }
  const blocksBySession = new Map<string, BlockRow[]>();
  for (const b of blocks) {
    const list = blocksBySession.get(b.session_id) ?? [];
    list.push(b);
    blocksBySession.set(b.session_id, list);
  }

  // HON-10. The preview is "before THIS visit", so it is built PER VISIT and
  // keyed by appointment id: a visit excludes the session linked to itself (a
  // session can start a few minutes before its booking's scheduled time) and
  // anything starting at or after its own start. A client booked twice today
  // gets two answers; the second sees the first visit's session as history,
  // which is exactly what it is. A client with no visit passed keeps one
  // unbounded answer keyed by client id.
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
  // A full window means the read stopped at its cap, so the history of any
  // client without a hit inside it is unproven rather than empty.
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
      // Migration 0114: voided passes never count in the dashboard preview.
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
          // Charting unification: feed live entries' observation_chips so the
          // reaction line reads the unified representation.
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
      // The two facts the builder needs to tell "nothing recorded" from
      // "nothing read". Batch-wide by construction: these reads are issued once
      // for the whole roster, so a failure is a failure for every row on it.
      // HON-10. A source found inside a full window is still the newest one
      // (everything newer than it is also inside the window); only a MISS is
      // unproven.
      clinicalUnavailable:
        clinicalUnavailable || (windowFull && !(lastTreatment && watchSource)),
      clientRecordUnavailable,
    });
    // WHERE each line came from. This describes the picks made above; it never changes them. "The latest
    // visit" is the newest live, non-void session before this appointment (a draft or incomplete session
    // counts: it is a charting state, not evidence of no visit).
    const latestVisit = pickNewestNonVoidSession(clientSessions);
    const sources: MemorySources = {
      ...NO_MEMORY_SOURCES,
      latestAt: latestVisit?.started_at ?? null,
      notes: watchSource
        ? { at: watchSource.started_at, isLatest: watchSource.id === latestVisit?.id }
        : null,
      // The setup line is read from the area treated most recently across ALL the client's blocks
      // (intelligence.areas[0]), which is not necessarily the visit pickLastTreatment chose: a newer visit
      // with only electrolysis or laser entries is "the last treatment" but supplies no setup. So the
      // source is the date of the area that supplies THIS line, never the chosen visit's.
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
