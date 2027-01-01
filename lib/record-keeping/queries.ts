import { createClient } from "@/lib/supabase/server";
import { isRecordUuid } from "@/lib/record-keeping/disinfectant-focus";
import { getSessionBlockAreasByBlockIds } from "@/lib/supabase/queries";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { blockAreasLabel } from "@/lib/sessions/block-areas";
import { hasLiveLaserEntry } from "@/lib/sessions/charted-session";
import {
  normalizeProbeLabel,
  chartedLifecycleStatus,
  type ProbeLotSuggestion,
  type ProbeLotSuggestions,
} from "@/lib/record-keeping/probe-lot-suggestion";
import {
  buildProbeLotOptions,
  type ProbeLotInventoryRow,
  type ProbeLotOption,
} from "@/lib/record-keeping/probe-lot-inventory";
import { addDays, todayInTz, utcInstantFromLocal } from "@/lib/booking/tz";
import {
  SUPPLY_EXPIRING_WITHIN_DAYS,
  supplyExpiryHorizon,
} from "@/lib/record-keeping/expiry";
import type {
  RecordKeepingDisinfectant,
  RecordKeepingExposureIncident,
  RecordKeepingSterileItem,
} from "@/lib/types/database";

export async function getSterileItemRecords(
  studioId: string,
  purpose: "log" | "copy-last" = "log",
): Promise<RecordKeepingSterileItem[]> {
  const supabase = await createClient();
  async function read(limit: number) {
    const { data, error } = await supabase
      .from("record_keeping_sterile_items")
      .select("*")
      .eq("studio_id", studioId)
      .order("date_purchased", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error) throw new Error("Failed to load sterile item records");
    return (data ?? []) as RecordKeepingSterileItem[];
  }

  if (purpose === "copy-last") {
    const records = await read(2);
    const [first, second] = records;
    if (
      !second ||
      first.date_purchased !== second.date_purchased ||
      first.created_at !== second.created_at
    ) {
      return records;
    }
  }
  return read(200);
}

export async function getSterileItemForReminder(
  studioId: string,
  itemId: string,
): Promise<RecordKeepingSterileItem | null> {
  if (!isRecordUuid(itemId)) return null;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("record_keeping_sterile_items")
      .select("*")
      .eq("studio_id", studioId)
      .eq("id", itemId)
      .is("date_discarded", null)
      .is("used_up_on", null)
      .maybeSingle();
    if (error || !data) return null;
    return data as RecordKeepingSterileItem;
  } catch {
    return null;
  }
}

export const EXPIRING_SUPPLIES_LIMIT = 50;

export async function getExpiringSterileItems(
  studioId: string,
  todayIso: string,
  options: { withinDays?: number; limit?: number } = {},
): Promise<
  Pick<
    RecordKeepingSterileItem,
    "id" | "item_description" | "manufacturer_name" | "expiry_date"
  >[]
> {
  const within = options.withinDays ?? SUPPLY_EXPIRING_WITHIN_DAYS;
  const supabase = await createClient();
  const horizon = supplyExpiryHorizon(todayIso, within);
  const { data, error } = await supabase
    .from("record_keeping_sterile_items")
    .select("id, item_description, manufacturer_name, expiry_date")
    .eq("studio_id", studioId)
    .is("date_discarded", null)
    .is("used_up_on", null)
    .not("expiry_date", "is", null)
    .lte("expiry_date", horizon)
    .order("expiry_date", { ascending: true })
    .limit(options.limit ?? EXPIRING_SUPPLIES_LIMIT);
  if (error) throw new Error("Failed to load expiring supplies");
  return (data ?? []) as Pick<
    RecordKeepingSterileItem,
    "id" | "item_description" | "manufacturer_name" | "expiry_date"
  >[];
}

export async function getProbeLotInventory(
  studioId: string,
  timezone: string,
): Promise<ProbeLotOption[]> {
  const supabase = await createClient();
  const today = todayInTz(timezone);
  const { data } = await supabase
    .from("record_keeping_sterile_items")
    .select(
      "id, probe_key, lot_number, item_description, manufacturer_name, expiry_date, date_discarded, used_up_on",
    )
    .eq("studio_id", studioId)
    .not("probe_key", "is", null)
    .not("lot_number", "is", null)
    .order("expiry_date", { ascending: false, nullsFirst: true })
    .order("date_purchased", { ascending: false, nullsFirst: false })
    .limit(500);
  const rows: ProbeLotInventoryRow[] = ((data ?? []) as Array<{
    id: string;
    probe_key: string | null;
    lot_number: string | null;
    item_description: string | null;
    manufacturer_name: string | null;
    expiry_date: string | null;
    date_discarded: string | null;
    used_up_on: string | null;
  }>).map((r) => ({
    id: r.id,
    probeKey: r.probe_key,
    lotNumber: (r.lot_number ?? "").trim(),
    itemDescription: r.item_description ?? "",
    manufacturerName: r.manufacturer_name ?? null,
    expiryDate: r.expiry_date,
    dateDiscarded: r.date_discarded,
    usedUpOn: r.used_up_on,
  }));
  return buildProbeLotOptions(rows, today);
}

export async function getLatestProbeLotByProbeKey(
  studioId: string,
): Promise<Record<string, string>> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("session_blocks")
    .select("probe_key, probe_lot_number, probe_lot_confirmed, created_at")
    .eq("studio_id", studioId)
    .not("probe_key", "is", null)
    .not("probe_lot_number", "is", null)
    .is("deleted_at", null)
    .order("probe_key", { ascending: true })
    .order("probe_lot_confirmed", { ascending: false })
    .order("created_at", { ascending: false });

  const map: Record<string, string> = {};
  for (const row of data ?? []) {
    const key = (row.probe_key as string | null)?.trim();
    const lot = (row.probe_lot_number as string | null)?.trim();
    if (!key || !lot) continue;
    if (!(key in map)) map[key] = lot;
  }
  return map;
}

export async function getProbeLotSuggestions(
  studioId: string,
  timezone: string,
): Promise<ProbeLotSuggestions> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("session_blocks")
    .select(
      "probe_key, probe_label, probe_lot_number, probe_lot_confirmed, probe_inventory_item_id, created_at",
    )
    .eq("studio_id", studioId)
    .not("probe_lot_number", "is", null)
    .is("deleted_at", null)
    .order("probe_lot_confirmed", { ascending: false })
    .order("created_at", { ascending: false });

  const byKey: Record<string, ProbeLotSuggestion> = {};
  const byLabel: Record<string, ProbeLotSuggestion> = {};
  const seedFirst = (
    map: Record<string, ProbeLotSuggestion>,
    slot: string,
    lot: string,
    confirmed: boolean,
    inventoryItemId: string | null,
  ) => {
    if (!(slot in map)) {
      map[slot] = {
        lot,
        confirmed,
        inventoryItemId,
        lastConfirmedInventoryItemId: null,
        lastCharted: "",
        lastChartedInventoryItemId: null,
        lastChartedLifecycle: null,
      };
    }
    if (
      confirmed &&
      inventoryItemId != null &&
      map[slot].lastConfirmedInventoryItemId == null
    ) {
      map[slot].lastConfirmedInventoryItemId = inventoryItemId;
    }
  };
  const seedLastCharted = (
    map: Record<string, ProbeLotSuggestion>,
    seenAt: Record<string, string>,
    slot: string,
    lot: string,
    createdAt: string,
    inventoryItemId: string | null,
  ) => {
    const previous = seenAt[slot];
    if (previous !== undefined && previous >= createdAt) return;
    seenAt[slot] = createdAt;
    map[slot].lastCharted = lot;
    map[slot].lastChartedInventoryItemId = inventoryItemId;
  };
  const lastChartedAtByKey: Record<string, string> = {};
  const lastChartedAtByLabel: Record<string, string> = {};
  for (const row of data ?? []) {
    const lot = (row.probe_lot_number as string | null)?.trim();
    if (!lot) continue;
    const confirmed = row.probe_lot_confirmed === true;
    const inventoryItemId =
      (row.probe_inventory_item_id as string | null) ?? null;
    const createdAt = (row.created_at as string | null) ?? "";
    const key = (row.probe_key as string | null)?.trim();
    if (key) {
      seedFirst(byKey, key, lot, confirmed, inventoryItemId);
      seedLastCharted(
        byKey,
        lastChartedAtByKey,
        key,
        lot,
        createdAt,
        inventoryItemId,
      );
    }
    const label = normalizeProbeLabel(row.probe_label as string | null);
    if (label) {
      seedFirst(byLabel, label, lot, confirmed, inventoryItemId);
      seedLastCharted(
        byLabel,
        lastChartedAtByLabel,
        label,
        lot,
        createdAt,
        inventoryItemId,
      );
    }
  }

  const chartedIds = [...Object.values(byKey), ...Object.values(byLabel)]
    .map((s) => s.lastChartedInventoryItemId)
    .filter((id): id is string => !!id);
  if (chartedIds.length > 0) {
    const today = todayInTz(timezone);
    const lifecycle = await getInventoryLifecycleByIds(studioId, chartedIds);
    for (const s of [...Object.values(byKey), ...Object.values(byLabel)]) {
      const id = s.lastChartedInventoryItemId;
      if (!id) continue;
      s.lastChartedLifecycle = lifecycle.ok
        ? chartedLifecycleStatus(lifecycle.byId.get(id), today)
        : "unknown";
    }
  }
  return { byKey, byLabel };
}

export type InventoryLifecycleFact = {
  id: string;
  expiryDate: string | null;
  dateDiscarded: string | null;
  usedUpOn: string | null;
};

export async function getInventoryLifecycleByIds(
  studioId: string,
  ids: ReadonlyArray<string>,
): Promise<
  { ok: true; byId: Map<string, InventoryLifecycleFact> } | { ok: false }
> {
  const unique = [...new Set(ids.map((i) => (i ?? "").trim()).filter(Boolean))];
  if (unique.length === 0) return { ok: true, byId: new Map() };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("record_keeping_sterile_items")
    .select("id, expiry_date, date_discarded, used_up_on")
    .eq("studio_id", studioId)
    .in("id", unique);
  if (error) return { ok: false };
  const byId = new Map<string, InventoryLifecycleFact>();
  for (const r of (data ?? []) as Array<{
    id: string;
    expiry_date: string | null;
    date_discarded: string | null;
    used_up_on: string | null;
  }>) {
    byId.set(r.id, {
      id: r.id,
      expiryDate: r.expiry_date,
      dateDiscarded: r.date_discarded,
      usedUpOn: r.used_up_on,
    });
  }
  return { ok: true, byId };
}

export async function getDisinfectantRecords(
  studioId: string,
): Promise<RecordKeepingDisinfectant[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("record_keeping_disinfectants")
    .select("*")
    .eq("studio_id", studioId)
    .order("date_prepared", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error("Failed to load disinfectant records");
  return (data ?? []) as RecordKeepingDisinfectant[];
}

export async function getOpenDisinfectantBatches(
  studioId: string,
): Promise<RecordKeepingDisinfectant[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("record_keeping_disinfectants")
    .select("*")
    .eq("studio_id", studioId)
    .is("date_discarded", null)
    .order("date_prepared", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error("Failed to load open disinfectant batches");
  return (data ?? []) as RecordKeepingDisinfectant[];
}

export async function getDisinfectantRecordForNotice(
  studioId: string,
  recordId: string,
): Promise<RecordKeepingDisinfectant | null> {
  if (!isRecordUuid(recordId)) return null;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("record_keeping_disinfectants")
      .select("*")
      .eq("studio_id", studioId)
      .eq("id", recordId)
      .is("date_discarded", null)
      .maybeSingle();
    if (error || !data) return null;
    return data as RecordKeepingDisinfectant;
  } catch {
    return null;
  }
}

export async function getExposureIncidentRecords(
  studioId: string,
): Promise<RecordKeepingExposureIncident[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("record_keeping_exposure_incidents")
    .select("*")
    .eq("studio_id", studioId)
    .order("incident_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error("Failed to load exposure incident records");
  return (data ?? []) as RecordKeepingExposureIncident[];
}

export type ClientProcedureRecord = {
  sessionId: string;
  clientId: string;
  clientRead: boolean;
  startedAt: string;
  modality: string;
  clientName: string;
  clientPreferredName: string | null;
  dateOfBirth: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  operatorId: string | null;
  operatorName: string | null;
  practitionerId?: string | null;
  aftercareExplainedAt: string | null;
  readOnly: boolean;
  laserCharted?: boolean;
  areas: Array<{
    name: string;
    probeLabel: string | null;
    probeLotNumber: string | null;
    minutesPerformed: number | null;
    machineFrequency: string | null;
  }>;
};

export type ProcedureRecordFilter = {
  clientId?: string | null;
  fromUtc?: string | null;
  toUtcExclusive?: string | null;
  limit?: number;
};

export function normalizeProcedureRecordFilter(raw: {
  clientId?: string;
  from?: string;
  to?: string;
}): { clientId: string | null; from: string | null; to: string | null } {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const realDay = (s: string | undefined): s is string => {
    if (!s || !day.test(s)) return false;
    const d = new Date(`${s}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
    const year = d.getUTCFullYear();
    return year >= 1900 && year <= 2100;
  };
  const clientId = raw.clientId && uuid.test(raw.clientId) ? raw.clientId : null;
  let from = realDay(raw.from) ? raw.from : null;
  let to = realDay(raw.to) ? raw.to : null;
  if (from && to && from > to) {
    from = null;
    to = null;
  }
  return { clientId, from, to };
}

export function utcInstantsForLocalDayRange(
  from: string | null,
  to: string | null,
  timezone: string,
): { fromUtc: string | null; toUtcExclusive: string | null } {
  return {
    fromUtc: from
      ? utcInstantFromLocal(from, "00:00", timezone).toISOString()
      : null,
    toUtcExclusive: to
      ? utcInstantFromLocal(addDays(to, 1), "00:00", timezone).toISOString()
      : null,
  };
}

export const FILTERED_PROCEDURE_RECORD_LIMIT = 200;

export const UNFILTERED_PROCEDURE_RECORD_LIMIT = 30;

type ProcedureBlockRow = {
  id: string;
  session_id: string;
  sort_order: number;
  primary_area: string | null;
  side: string | null;
  block_name: string | null;
  probe_label: string | null;
  probe_lot_number: string | null;
  minutes_performed: number | null;
  machine_frequency: string | null;
};

export type ProcedureCompletenessRecord = Omit<ClientProcedureRecord, "areas" | "modality" | "clientPreferredName"> & {
  areas: ReadonlyArray<Pick<ClientProcedureRecord["areas"][number], "probeLotNumber">>;
};

export async function getProcedureCompletenessRecords(
  studioId: string,
  limit: number,
): Promise<ProcedureCompletenessRecord[]> {
  return readProcedureRecords(studioId, { limit }, async (blocks) =>
    groupProcedureAreas(blocks, (b) => ({ probeLotNumber: b.probe_lot_number ?? null })),
  );
}

export async function getClientProcedureRecords(
  studioId: string,
  filter: ProcedureRecordFilter = {},
): Promise<ClientProcedureRecord[]> {
  return readProcedureRecords(studioId, filter, loadProcedureAreas);
}

async function readProcedureRecords<Area>(
  studioId: string,
  filter: ProcedureRecordFilter,
  loadAreas: (blocks: ProcedureBlockRow[], studioId: string) => Promise<Map<string, Area[]>>,
) {
  const supabase = await createClient();
  let query = supabase
    .from("sessions")
    .select(
      "id, client_id, started_at, modality, record_status, practitioner_id, performed_by_practitioner_id, aftercare_and_risks_explained_at, laser_entries(deleted_at), clients(id, name, preferred_name, date_of_birth, phone, email, address)",
    )
    .eq("studio_id", studioId)
    .is("deleted_at", null);
  if (filter.clientId) query = query.eq("client_id", filter.clientId);
  if (filter.fromUtc) query = query.gte("started_at", filter.fromUtc);
  if (filter.toUtcExclusive)
    query = query.lt("started_at", filter.toUtcExclusive);
  const limit =
    filter.limit ??
    (filter.clientId
      ? FILTERED_PROCEDURE_RECORD_LIMIT
      : UNFILTERED_PROCEDURE_RECORD_LIMIT);
  const { data: sessions, error: sessionsError } = await query
    .order("started_at", { ascending: false })
    .limit(limit);
  if (sessionsError) throw new Error("Failed to load procedure records");
  if (!sessions || sessions.length === 0) return [];

  const sessionIds = sessions.map((s) => s.id as string);
  const [blocksRead, { data: practitioners, error: practitionersError }] = await Promise.all([
    readInChunks<ProcedureBlockRow>(sessionIds, (chunk) =>
      supabase
        .from("session_blocks")
        .select(
          "id, session_id, sort_order, primary_area, side, block_name, probe_label, probe_lot_number, minutes_performed, machine_frequency",
        )
        .eq("studio_id", studioId)
        .in("session_id", chunk)
        .is("deleted_at", null)
        .order("sort_order", { ascending: true }),
    ),
    supabase
      .from("practitioners")
      .select("id, display_name, email")
      .eq("studio_id", studioId),
  ]);
  if (!blocksRead.ok || practitionersError) throw new Error("Failed to load procedure records");
  const blocksBySession = await loadAreas(blocksRead.rows, studioId);
  const practitionerName = new Map<string, string>(
    (practitioners ?? []).map((p) => [
      p.id as string,
      ((p.display_name as string | null)?.trim() ||
        (p.email as string)) as string,
    ]),
  );
  return sessions.map((s) => {
    const clientEmbed = (s as { clients: unknown }).clients;
    const client = (Array.isArray(clientEmbed) ? clientEmbed[0] : clientEmbed) as {
      id?: string;
      name?: string;
      preferred_name?: string | null;
      date_of_birth?: string | null;
      phone?: string | null;
      email?: string | null;
      address?: string | null;
    } | null;
    const operatorId =
      (s.performed_by_practitioner_id as string | null) ??
      (s.practitioner_id as string | null);
    return {
      sessionId: s.id as string,
      clientId: s.client_id as string,
      clientRead: client != null,
      startedAt: s.started_at as string,
      modality: s.modality as string,
      clientName: client?.name ?? "",
      clientPreferredName: client?.preferred_name ?? null,
      dateOfBirth: client?.date_of_birth ?? null,
      phone: client?.phone ?? null,
      email: client?.email ?? null,
      address: client?.address ?? null,
      operatorId,
      operatorName: operatorId
        ? (practitionerName.get(operatorId) ?? null)
        : null,
      practitionerId: (s.practitioner_id as string | null) ?? null,
      aftercareExplainedAt:
        (s.aftercare_and_risks_explained_at as string | null) ?? null,
      readOnly: s.record_status === "finalized" || s.record_status === "void",
      laserCharted: hasLiveLaserEntry((s as { laser_entries?: Array<{ deleted_at: string | null }> | null }).laser_entries),
      areas: blocksBySession.get(s.id as string) ?? [],
    };
  });
}

function groupProcedureAreas<Area>(
  blocks: ProcedureBlockRow[],
  project: (block: ProcedureBlockRow) => Area,
) {
  const bySession = new Map<string, Area[]>();
  for (const block of blocks) {
    const list = bySession.get(block.session_id) ?? [];
    list.push(project(block));
    bySession.set(block.session_id, list);
  }
  return bySession;
}

async function loadProcedureAreas(blocks: ProcedureBlockRow[], studioId: string) {
  blocks.sort((a, b) => a.sort_order - b.sort_order);
  const areas = await getSessionBlockAreasByBlockIds(blocks.map((b) => b.id), studioId);
  return groupProcedureAreas(blocks, (b) => ({
    name: blockAreasLabel(areas.get(b.id), b) || b.block_name?.trim() || `Treatment area ${b.sort_order}`,
    probeLabel: b.probe_label ?? null,
    probeLotNumber: b.probe_lot_number ?? null,
    minutesPerformed: b.minutes_performed ?? null,
    machineFrequency: (b.machine_frequency as string | null) ?? null,
  }));
}

import type { RecordKeepingAuditEvent } from "@/lib/types/database";

export const AUDIT_EVENT_READ_LIMIT = 500;

export const AUDIT_HISTORY_ID_CHUNK = 50;

export type AuditHistoryByRecord = {
  byRecord: ReadonlyMap<string, RecordKeepingAuditEvent[]>;
  unavailableRecordIds: ReadonlySet<string>;
};

export const EMPTY_AUDIT_HISTORY: AuditHistoryByRecord = Object.freeze({
  byRecord: new Map<string, RecordKeepingAuditEvent[]>(),
  unavailableRecordIds: new Set<string>(),
});

function warnAuditHistoryUnavailable(
  recordType: string,
  unavailable: number,
  reason: "error" | "truncated",
): void {
  try {
    console.error(
      JSON.stringify({
        event: "record_keeping_audit_history_unavailable",
        record_type: recordType,
        unavailable_record_count: unavailable,
        reason,
      }),
    );
  } catch {
    console.error("record_keeping_audit_history_unavailable");
  }
}

function chunkIds(ids: readonly string[], size: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

export async function getAuditEventsByRecord(
  studioId: string,
  recordType: RecordKeepingAuditEvent["record_type"],
  recordIds: string[],
): Promise<AuditHistoryByRecord> {
  const ids = [...new Set(recordIds)].filter(Boolean);
  if (ids.length === 0) return EMPTY_AUDIT_HISTORY;

  const supabase = await createClient();

  const byRecord = new Map<string, RecordKeepingAuditEvent[]>();
  const unavailableRecordIds = new Set<string>();
  let sawError = false;

  const results = await Promise.all(
    chunkIds(ids, AUDIT_HISTORY_ID_CHUNK).map(async (chunk) => {
      try {
        const { data, error } = await supabase
          .from("record_keeping_audit_events")
          .select("*")
          .eq("studio_id", studioId)
          .eq("record_type", recordType)
          .in("record_id", chunk)
          .order("created_at", { ascending: false })
          .limit(AUDIT_EVENT_READ_LIMIT);
        if (error) return { chunk, rows: null };
        return { chunk, rows: (data ?? []) as RecordKeepingAuditEvent[] };
      } catch {
        return { chunk, rows: null };
      }
    }),
  );

  for (const { chunk, rows } of results) {
    if (rows === null) {
      sawError = true;
      for (const id of chunk) unavailableRecordIds.add(id);
      continue;
    }
    for (const row of rows) {
      const list = byRecord.get(row.record_id) ?? [];
      list.push(row);
      byRecord.set(row.record_id, list);
    }
    if (rows.length >= AUDIT_EVENT_READ_LIMIT) {
      for (const id of chunk) {
        if (!byRecord.has(id)) unavailableRecordIds.add(id);
      }
    }
  }

  if (unavailableRecordIds.size > 0) {
    warnAuditHistoryUnavailable(
      recordType,
      unavailableRecordIds.size,
      sawError ? "error" : "truncated",
    );
  }
  return { byRecord, unavailableRecordIds };
}

export async function getProcedureAuditEvents(
  studioId: string,
  sessionIds: string[],
): Promise<AuditHistoryByRecord> {
  const ids = [...new Set(sessionIds)].filter(Boolean);
  if (ids.length === 0) return EMPTY_AUDIT_HISTORY;
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("record_keeping_audit_events")
    .select("*")
    .eq("studio_id", studioId)
    .in("record_type", ["session_aftercare", "session_block_probe_lot"])
    .order("created_at", { ascending: false })
    .limit(AUDIT_EVENT_READ_LIMIT);

  if (error) {
    warnAuditHistoryUnavailable("session_aftercare", ids.length, "error");
    return {
      byRecord: new Map<string, RecordKeepingAuditEvent[]>(),
      unavailableRecordIds: new Set(ids),
    };
  }

  const rows = (data ?? []) as RecordKeepingAuditEvent[];
  const byRecord = new Map<string, RecordKeepingAuditEvent[]>();
  const wanted = new Set(ids);
  for (const row of rows) {
    const sessionId =
      row.record_type === "session_aftercare"
        ? row.record_id
        : ((row.metadata?.session_id as string | undefined) ?? "");
    if (!wanted.has(sessionId)) continue;
    const list = byRecord.get(sessionId) ?? [];
    list.push(row);
    byRecord.set(sessionId, list);
  }

  const unavailableRecordIds = new Set<string>();
  if (rows.length >= AUDIT_EVENT_READ_LIMIT) {
    for (const id of ids) if (!byRecord.has(id)) unavailableRecordIds.add(id);
    if (unavailableRecordIds.size > 0) {
      warnAuditHistoryUnavailable(
        "session_aftercare",
        unavailableRecordIds.size,
        "truncated",
      );
    }
  }
  return { byRecord, unavailableRecordIds };
}

export function escapeIlikeExact(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

export function normalizeLotSearch(raw: string | undefined | null): string | null {
  const t = raw?.trim();
  return t && t.length > 0 ? t : null;
}

export type LotUsage = {
  blockId: string;
  sessionId: string;
  clientId: string | null;
  clientName: string | null;
  clientPreferredName: string | null;
  startedAt: string | null;
  modality: string | null;
  areaName: string | null;
  probeLabel: string | null;
  machineFrequency: string | null;
  operatorName: string | null;
  aftercareExplainedAt: string | null;
};

export type LotTraceability = {
  lot: string;
  sterileItems: RecordKeepingSterileItem[];
  usages: LotUsage[];
};

export async function getLotTraceability(
  studioId: string,
  lotRaw: string,
): Promise<LotTraceability | null> {
  const lot = normalizeLotSearch(lotRaw);
  if (!lot) return null;
  const pattern = escapeIlikeExact(lot);

  const supabase = await createClient();
  const [
    { data: items, error: itemsError },
    { data: blockRows, error: blockRowsError },
    { data: practitioners, error: practitionersError },
  ] = await Promise.all([
    supabase
      .from("record_keeping_sterile_items")
      .select("*")
      .eq("studio_id", studioId)
      .ilike("lot_number", pattern)
      .order("date_purchased", { ascending: false })
      .limit(50),
    supabase
      .from("session_blocks")
      .select(
        "id, session_id, primary_area, side, block_name, sort_order, probe_label, machine_frequency, probe_lot_number, session:sessions(id, started_at, modality, client_id, aftercare_and_risks_explained_at, performed_by_practitioner_id, practitioner_id, client:clients(id, name, preferred_name))",
      )
      .eq("studio_id", studioId)
      .ilike("probe_lot_number", pattern)
      .is("deleted_at", null)
      .limit(200),
    supabase
      .from("practitioners")
      .select("id, display_name, email")
      .eq("studio_id", studioId),
  ]);
  if (itemsError || blockRowsError || practitionersError) {
    throw new Error("Failed to load lot traceability");
  }

  const practitionerName = new Map<string, string>(
    ((practitioners ?? []) as Array<{
      id: string;
      display_name: string | null;
      email: string;
    }>).map((p) => [p.id, p.display_name?.trim() || p.email]),
  );

  const lotAreasByBlock = await getSessionBlockAreasByBlockIds(
    ((blockRows ?? []) as Array<{ id: string }>).map((b) => b.id),
    studioId,
  );

  type RawUsage = {
    id: string;
    session_id: string;
    primary_area: string | null;
    side: string | null;
    block_name: string | null;
    sort_order: number;
    probe_label: string | null;
    machine_frequency: string | null;
    session:
      | {
          id: string;
          started_at: string;
          modality: string;
          client_id: string;
          aftercare_and_risks_explained_at: string | null;
          performed_by_practitioner_id: string | null;
          practitioner_id: string | null;
          client:
            | { id: string; name: string; preferred_name: string | null }
            | { id: string; name: string; preferred_name: string | null }[]
            | null;
        }
      | {
          id: string;
          started_at: string;
          modality: string;
          client_id: string;
          aftercare_and_risks_explained_at: string | null;
          performed_by_practitioner_id: string | null;
          practitioner_id: string | null;
          client:
            | { id: string; name: string; preferred_name: string | null }
            | { id: string; name: string; preferred_name: string | null }[]
            | null;
        }[]
      | null;
  };

  const usages: LotUsage[] = ((blockRows ?? []) as RawUsage[])
    .map((b) => {
      const sess = Array.isArray(b.session) ? (b.session[0] ?? null) : b.session;
      const client = sess
        ? Array.isArray(sess.client)
          ? (sess.client[0] ?? null)
          : sess.client
        : null;
      const operatorId =
        sess?.performed_by_practitioner_id ?? sess?.practitioner_id ?? null;
      return {
        blockId: b.id,
        sessionId: sess?.id ?? b.session_id,
        clientId: client?.id ?? null,
        clientName: client?.name ?? null,
        clientPreferredName: client?.preferred_name ?? null,
        startedAt: sess?.started_at ?? null,
        modality: sess?.modality ?? null,
        areaName:
          blockAreasLabel(lotAreasByBlock.get(b.id), {
            primary_area: b.primary_area,
            side: b.side,
          }) ||
          b.block_name?.trim() ||
          `Treatment area ${b.sort_order}`,
        probeLabel: b.probe_label,
        machineFrequency: b.machine_frequency,
        operatorName: operatorId
          ? (practitionerName.get(operatorId) ?? null)
          : null,
        aftercareExplainedAt: sess?.aftercare_and_risks_explained_at ?? null,
      };
    })
    .sort((a, b) => ((a.startedAt ?? "") < (b.startedAt ?? "") ? 1 : -1));

  return {
    lot,
    sterileItems: (items ?? []) as RecordKeepingSterileItem[],
    usages,
  };
}
