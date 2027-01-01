"use server";

import { createClient } from "@/lib/supabase/server";
import {
  getCurrentPractitionerWithStudio,
  getSessionBlockAreasByBlockIds,
} from "@/lib/supabase/queries";
import { blockAreasLabel } from "@/lib/sessions/block-areas";
import {
  capResults,
  CLIENT_SCAN_CAP_PER_READ,
  containsPattern,
  orIlike,
  sanitizeQuery,
  statusForQuery,
  SEARCH_MIN_CHARS,
  type SearchResult,
} from "@/lib/search/global-search";
import {
  navResults,
  type NavSearchContext,
} from "@/lib/search/navigation-registry";
import { mergeMemoryBlockRows } from "@/lib/search/treatment-memory-merge";
import {
  appointmentIdsForReference,
  normalizeAppointmentReference,
  REFERENCE_SCAN_CAP,
  REFERENCE_SCAN_PAGE,
} from "@/lib/search/appointment-reference";
import { clientDisplayName } from "@/lib/clients/identity";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { PREFERRED_NAME_COLUMN, preferredNameColumn } from "@/lib/clients/preferred-name-read";
import {
  hasNameQuery,
  matchesClientSearch,
  nameCandidatePatterns,
  NON_ASCII_NAME_REGEX,
  phoneCandidatePattern,
  sortByMatchRank,
} from "@/lib/clients/name-search";

const CLIENT_CAP = 5;

const CLIENT_CANDIDATE_PAGE = 1000;
const APPOINTMENT_CAP = 4;
const MEMORY_CAP = 4;
const RECORD_CAP = 3;

const MEMORY_CHILD_CANDIDATE_CAP = MEMORY_CAP * 5;

const MEMORY_BLOCK_SELECT =
  "id, session_id, primary_area, side, block_name, caution_note, reaction_notes, probe_label, probe_lot_number, created_at, session:sessions!inner(client_id, started_at, deleted_at, record_status, client:clients(name, preferred_name))";

const SESSION_ACTIVE_FILTERS = {
  deletedAt: "session.deleted_at",
  recordStatus: "session.record_status",
} as const;
const VOID_RECORD_STATUS = "void";

type MemoryBlockSession = {
  client_id: string | null;
  started_at: string | null;
  deleted_at: string | null;
  record_status: string | null;
  client: { name: string | null; preferred_name?: string | null } | Array<{ name: string | null; preferred_name?: string | null }> | null;
};

type MemoryBlockRow = {
  id: string;
  session_id: string | null;
  primary_area: string | null;
  side: string | null;
  block_name: string | null;
  caution_note: string | null;
  reaction_notes: string | null;
  probe_label: string | null;
  probe_lot_number: string | null;
  created_at: string | null;
  session: MemoryBlockSession | MemoryBlockSession[] | null;
};

function fmtDate(iso: string | null | undefined): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toISOString().slice(0, 10);
}

class SearchReadFailed extends Error {}

function rowsOrFail<T>(r: { data: T[] | null; error: unknown }): T[] {
  if (r.error) throw new SearchReadFailed();
  return r.data ?? [];
}

type ClientSearchRow = {
  id: string;
  name: string | null;
  preferred_name?: string | null;
  email: string | null;
  phone: string | null;
};

type ClientSearch = { rows: ClientSearchRow[]; truncated: boolean };

class MissingPreferredNameColumn extends Error {}

async function searchClientRows(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  query: string,
  like: string,
): Promise<ClientSearch | null> {
  try {
    return await searchClientRowsWith(supabase, studioId, query, like, true);
  } catch (e) {
    if (!(e instanceof MissingPreferredNameColumn)) throw e;
    return searchClientRowsWith(supabase, studioId, query, like, false);
  }
}

async function searchClientRowsWith(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  query: string,
  like: string,
  includePreferred: boolean,
): Promise<ClientSearch | null> {
  const base = (offset: number) =>
    supabase
      .from("clients")
      .select(
        `id, name, ${preferredNameColumn(includePreferred)}email, phone`,
        offset === 0 ? { count: "exact" } : undefined,
      )
      .eq("studio_id", studioId)
      .is("archived_at", null);

  const confirmed = async (
    read: (candidates: ReturnType<typeof base>) => ReturnType<typeof base>,
  ): Promise<ClientSearch | null> => {
    let found: ClientSearchRow[] = [];
    for (let offset = 0; ; ) {
      const { data, error, count } = await read(base(offset))
        .order("name")
        .order("id")
        .range(offset, Math.min(offset + CLIENT_CANDIDATE_PAGE - 1, CLIENT_SCAN_CAP_PER_READ));
      if (error) {
        if (includePreferred && isMissingColumnError(error, PREFERRED_NAME_COLUMN)) throw new MissingPreferredNameColumn();
        return null;
      }
      const page = (data ?? []) as unknown as ClientSearchRow[];
      if (page.length === 0) return { rows: found, truncated: false };
      for (const [i, row] of page.entries()) {
        if (offset + i >= CLIENT_SCAN_CAP_PER_READ) return { rows: found, truncated: true };
        if (!matchesClientSearch(row, query)) continue;
        found.push(row);
      }
      found = sortByMatchRank(found, query).slice(0, CLIENT_CAP);
      if (offset === 0 && count === page.length) return { rows: found, truncated: false };
      offset += page.length;
    }
  };

  const namePatterns = nameCandidatePatterns(query);
  const phonePattern = phoneCandidatePattern(query);
  const none = Promise.resolve<ClientSearch>({ rows: [], truncated: false });

  const [direct, asciiNamed, otherNamed, phoned, otherPreferred] = await Promise.all([
    confirmed((q) =>
      q.or(orIlike(includePreferred ? ["name", "preferred_name", "email", "phone"] : ["name", "email", "phone"], like)),
    ),
    namePatterns.length > 0
      ? confirmed((q) => {
          for (const pattern of namePatterns) {
            q = includePreferred ? q.or(orIlike(["name", "preferred_name"], pattern)) : q.ilike("name", pattern);
          }
          return q;
        })
      : none,
    hasNameQuery(query) ? confirmed((q) => q.filter("name", "match", NON_ASCII_NAME_REGEX)) : none,
    phonePattern ? confirmed((q) => q.ilike("phone", phonePattern)) : none,
    includePreferred && hasNameQuery(query)
      ? confirmed((q) => q.filter("preferred_name", "match", NON_ASCII_NAME_REGEX))
      : none,
  ]);
  if (!direct || !asciiNamed || !otherNamed || !phoned || !otherPreferred) return null;

  const seen = new Set<string>();
  const rows: ClientSearchRow[] = [];
  for (const row of direct.rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  for (const row of [...asciiNamed.rows, ...otherNamed.rows, ...phoned.rows, ...otherPreferred.rows]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  return {
    rows: sortByMatchRank(rows, query).slice(0, CLIENT_CAP),
    truncated: [direct, asciiNamed, otherNamed, phoned, otherPreferred].some((r) => r.truncated),
  };
}

type GlobalSearchResponse =
  | { ok: true; results: SearchResult[]; clientsTruncated?: true; referenceTruncated?: true }
  | { ok: false };

export async function globalSearchAction(
  rawQuery: string,
): Promise<GlobalSearchResponse> {
  try {
    return await runGlobalSearch(rawQuery);
  } catch (e) {
    if (e instanceof SearchReadFailed) return { ok: false };
    throw e;
  }
}

async function runGlobalSearch(rawQuery: string): Promise<GlobalSearchResponse> {
  let studioId: string;
  let navContext: NavSearchContext;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    studioId = studio.id;
    navContext = {
      isOwner: practitioner?.role === "owner",
      googleCalendarEnabled: studio.google_calendar_connection_enabled === true,
      separateSchedules: studio.practitioner_capacity_enabled === true,
    };
  } catch {
    return { ok: false };
  }

  const query = sanitizeQuery(rawQuery ?? "");
  if (query.length < SEARCH_MIN_CHARS) {
    return { ok: true, results: capResults(navResults("", navContext)) };
  }
  const like = containsPattern(query);
  const supabase = await createClient();

  const [
    clientSearch,
    blockRows,
    childAreaRows,
    noteRows,
    sterileRows,
    disinfectantRows,
    serviceRows,
  ] = await Promise.all([
    searchClientRows(supabase, studioId, query, like),
    supabase
      .from("session_blocks")
      .select(MEMORY_BLOCK_SELECT)
      .eq("studio_id", studioId)
      .is("deleted_at", null)
      .is(SESSION_ACTIVE_FILTERS.deletedAt, null)
      .neq(SESSION_ACTIVE_FILTERS.recordStatus, VOID_RECORD_STATUS)
      .or(
        orIlike(
          ["primary_area", "block_name", "caution_note", "reaction_notes", "probe_label", "probe_lot_number"],
          like,
        ),
      )
      .order("created_at", { ascending: false })
      .limit(MEMORY_CAP)
      .then(rowsOrFail),
    supabase
      .from("session_block_areas")
      .select("session_block_id")
      .eq("studio_id", studioId)
      .ilike("area", like)
      .order("created_at", { ascending: false })
      .limit(MEMORY_CHILD_CANDIDATE_CAP)
      .then(rowsOrFail),
    supabase
      .from("sessions")
      .select("id, client_id, started_at, next_session_note, client:clients(name, preferred_name)")
      .eq("studio_id", studioId)
      .is("deleted_at", null)
      .neq("record_status", VOID_RECORD_STATUS)
      .ilike("next_session_note", like)
      .order("started_at", { ascending: false })
      .limit(2)
      .then(rowsOrFail),
    supabase
      .from("record_keeping_sterile_items")
      .select("id, item_description, lot_number, date_purchased")
      .eq("studio_id", studioId)
      .or(orIlike(["lot_number", "item_description"], like))
      .order("date_purchased", { ascending: false })
      .limit(RECORD_CAP)
      .then(rowsOrFail),
    supabase
      .from("record_keeping_disinfectants")
      .select("id, disinfectant_name, date_prepared")
      .eq("studio_id", studioId)
      .ilike("disinfectant_name", like)
      .order("date_prepared", { ascending: false })
      .limit(2)
      .then(rowsOrFail),
    supabase
      .from("services")
      .select("id")
      .eq("studio_id", studioId)
      .ilike("name", like)
      .limit(3)
      .then(rowsOrFail),
  ]);
  if (clientSearch === null) return { ok: false };
  const clientRows = clientSearch.rows;

  const clientIds = clientRows.map((c) => c.id as string);
  const status = statusForQuery(query);
  const childBlockIds = [
    ...new Set(
      (childAreaRows as Array<{ session_block_id?: unknown }>)
        .map((r) => r.session_block_id)
        .filter((id): id is string => typeof id === "string" && id !== ""),
    ),
  ];
  const [apptByClient, apptByService, apptByStatus, childBlockRows] = await Promise.all([
    clientIds.length > 0
      ? supabase
          .from("appointments")
          .select(
            "id, starts_at, status, client:clients(name, preferred_name), service:services(name)",
          )
          .eq("studio_id", studioId)
          .in("client_id", clientIds)
          .order("starts_at", { ascending: false })
          .limit(APPOINTMENT_CAP)
          .then(rowsOrFail)
      : Promise.resolve([]),
    serviceRows.length > 0
      ? supabase
          .from("appointments")
          .select(
            "id, starts_at, status, client:clients(name, preferred_name), service:services(name)",
          )
          .eq("studio_id", studioId)
          .in("service_id", serviceRows.map((s) => s.id as string))
          .order("starts_at", { ascending: false })
          .limit(3)
          .then(rowsOrFail)
      : Promise.resolve([]),
    status
      ? supabase
          .from("appointments")
          .select(
            "id, starts_at, status, client:clients(name, preferred_name), service:services(name)",
          )
          .eq("studio_id", studioId)
          .eq("status", status)
          .order("starts_at", { ascending: false })
          .limit(3)
          .then(rowsOrFail)
      : Promise.resolve([]),
    childBlockIds.length > 0
      ? supabase
          .from("session_blocks")
          .select(MEMORY_BLOCK_SELECT)
          .eq("studio_id", studioId)
          .is("deleted_at", null)
          .is(SESSION_ACTIVE_FILTERS.deletedAt, null)
          .neq(SESSION_ACTIVE_FILTERS.recordStatus, VOID_RECORD_STATUS)
          .in("id", childBlockIds)
          .order("created_at", { ascending: false })
          .limit(MEMORY_CAP)
          .then(rowsOrFail)
      : Promise.resolve([]),
  ]);

  const results: SearchResult[] = [];

  for (const c of clientRows) {
    results.push({
      id: `client:${c.id}`,
      type: "client",
      title: clientDisplayName(c) || "Client",
      subtitle:
        (c.email as string | null) || (c.phone as string | null) || undefined,
      href: `/clients/${c.id}`,
    });
  }

  const seenAppointments = new Set<string>();
  for (const a of [...apptByClient, ...apptByService, ...apptByStatus]) {
    const id = a.id as string;
    if (seenAppointments.has(id)) continue;
    seenAppointments.add(id);
    if (seenAppointments.size > APPOINTMENT_CAP) break;
    results.push(appointmentResult(a));
  }

  const memoryBlockRows = mergeMemoryBlockRows<MemoryBlockRow>(
    blockRows as unknown as MemoryBlockRow[],
    childBlockRows as unknown as MemoryBlockRow[],
    MEMORY_CAP,
  );

  const searchAreasByBlock = await getSessionBlockAreasByBlockIds(
    memoryBlockRows.map((b) => b.id),
    studioId,
  );
  for (const b of memoryBlockRows) {
    const session = Array.isArray(b.session) ? b.session[0] : b.session;
    if (
      !session ||
      typeof session.client_id !== "string" ||
      session.client_id === "" ||
      typeof b.session_id !== "string" ||
      b.session_id === "" ||
      session.deleted_at != null ||
      session.record_status === VOID_RECORD_STATUS
    ) {
      continue;
    }
    const client = Array.isArray(session?.client)
      ? session?.client[0]
      : session?.client;
    const area =
      blockAreasLabel(searchAreasByBlock.get(b.id as string), {
        primary_area: b.primary_area as string | null,
        side: b.side as string | null,
      }) ||
      (b.block_name as string | null) ||
      "Treatment area";
    const lot = b.probe_lot_number as string | null;
    const caution = b.caution_note as string | null;
    results.push({
      id: `memory:block:${b.id}`,
      type: "memory",
      title: clientDisplayName({ name: client?.name ?? "", preferred_name: client?.preferred_name }) || "Session",
      subtitle: caution
        ? `Recorded caution · ${area}`
        : lot
          ? `Probe lot ${lot} · ${area}`
          : `Session · ${area}`,
      href: `/clients/${session?.client_id}/sessions/${b.session_id}`,
      date: fmtDate((session?.started_at as string) ?? (b.created_at as string)),
    });
  }
  for (const s of noteRows) {
    const client = Array.isArray(s.client) ? s.client[0] : s.client;
    results.push({
      id: `memory:note:${s.id}`,
      type: "memory",
      title: clientDisplayName({ name: client?.name ?? "", preferred_name: client?.preferred_name }) || "Session",
      subtitle: "Recorded treatment note",
      href: `/clients/${s.client_id}/sessions/${s.id}`,
      date: fmtDate(s.started_at as string),
    });
  }

  for (const r of sterileRows) {
    const lot = r.lot_number as string | null;
    results.push({
      id: `record:sterile:${r.id}`,
      type: "record",
      title: (r.item_description as string) || "Sterile item",
      subtitle: lot ? `Lot ${lot}` : "Sterile item record",
      href: lot
        ? `/records?section=sterile&lot=${encodeURIComponent(lot)}`
        : "/records?section=sterile",
      date: fmtDate(r.date_purchased as string),
    });
  }
  for (const r of disinfectantRows) {
    results.push({
      id: `record:disinfectant:${r.id}`,
      type: "record",
      title: (r.disinfectant_name as string) || "Disinfectant",
      subtitle: "Disinfectant record",
      href: "/records?section=disinfectants",
      date: fmtDate(r.date_prepared as string),
    });
  }

  results.push(...navResults(query, navContext));

  const reference = normalizeAppointmentReference(query);
  const byReference = reference
    ? await appointmentReferenceResults(supabase, studioId, reference)
    : { results: [], truncated: false };
  const referenceIds = new Set(byReference.results.map((r) => r.id));

  return {
    ok: true,
    results: capResults([...byReference.results, ...results.filter((r) => !referenceIds.has(r.id))]),
    ...(clientSearch.truncated ? { clientsTruncated: true as const } : {}),
    ...(byReference.truncated ? { referenceTruncated: true as const } : {}),
  };
}

function appointmentResult(a: {
  id?: unknown; starts_at?: unknown; status?: unknown; client?: unknown; service?: unknown;
}): SearchResult {
  const client = (Array.isArray(a.client) ? a.client[0] : a.client) as { name?: string | null; preferred_name?: string | null } | null | undefined;
  const service = (Array.isArray(a.service) ? a.service[0] : a.service) as { name?: string | null } | null | undefined;
  const id = a.id as string;
  return {
    id: `appointment:${id}`,
    type: "appointment",
    title: clientDisplayName({ name: client?.name ?? "", preferred_name: client?.preferred_name }) || "Appointment",
    subtitle: (service?.name as string) || undefined,
    href: `/calendar/${id}`,
    date: fmtDate(a.starts_at as string),
    badge: (a.status as string) || undefined,
  };
}

async function appointmentReferenceResults(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  reference: string,
): Promise<{ results: SearchResult[]; truncated: boolean }> {
  const readPage = async (afterId: string, limit: number) => {
    let query = supabase
      .from("appointments")
      .select("id")
      .eq("studio_id", studioId)
      .order("id");
    if (afterId) query = query.gt("id", afterId);
    const { data, error } = await query.limit(limit);
    if (error || !Array.isArray(data) || data.length > limit) throw new SearchReadFailed();
    let cursor = afterId;
    return data.map(row => {
      if (typeof row?.id !== "string" || row.id <= cursor) throw new SearchReadFailed();
      cursor = row.id;
      return cursor;
    });
  };

  const matched: string[] = [];
  let afterId = "";
  let scanned = 0;
  while (scanned < REFERENCE_SCAN_CAP) {
    const ids = await readPage(afterId, Math.min(REFERENCE_SCAN_PAGE, REFERENCE_SCAN_CAP - scanned));
    if (ids.length === 0) break;
    afterId = ids[ids.length - 1];
    matched.push(...appointmentIdsForReference(reference, ids));
    scanned += ids.length;
  }
  const truncated = scanned >= REFERENCE_SCAN_CAP && (await readPage(afterId, 1)).length > 0;
  if (matched.length === 0) return { results: [], truncated };
  const rows = rowsOrFail(
    await supabase
      .from("appointments")
      .select("id, starts_at, status, client:clients(name, preferred_name), service:services(name)")
      .eq("studio_id", studioId)
      .in("id", matched)
      .order("starts_at", { ascending: false }),
  );
  if (!Array.isArray(rows) || rows.length !== matched.length) throw new SearchReadFailed();
  const remaining = new Set(matched);
  for (const row of rows) {
    if (!row || !remaining.delete(row.id)) throw new SearchReadFailed();
  }
  return {
    truncated,
    results: rows.map(appointmentResult),
  };
}
