import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { buildAreaMinutesBreakdown } from "./area-bucket";
import type { Session, SessionBlock, SessionBlockArea, TreatmentGoal } from "@/lib/types/database";
import type {
  AreaBreakdownRow,
  EmailTreatmentTimeContext,
  SessionRunningTotal,
  TotalTreatmentTime,
} from "./format";
import { dbErrorCode } from "@/lib/logging/error-class";
import { countedSessionIds } from "./counted-sessions";

export type {
  AreaBreakdownRow,
  EmailTreatmentTimeContext,
  SessionRunningTotal,
  TotalTreatmentTime,
} from "./format";

export {
  buildTreatmentTimeLine,
  formatMinutes,
  relativeLastSession,
} from "./format";

type MinutesBlock = Pick<SessionBlock, "minutes_performed" | "deleted_at">;
type MinutesRow = Pick<Session, "id" | "started_at"> & {
  blocks: MinutesBlock[];
  electrolysis_entries: Array<{ deleted_at: string | null }>;
  laser_entries: Array<{ deleted_at: string | null }>;
};

type AreaRow = Omit<MinutesRow, "blocks"> & {
  studio_id: string;
  blocks: Array<MinutesBlock & Pick<SessionBlock, "block_name" | "primary_area"> & {
    structured_areas: Pick<SessionBlockArea, "id" | "area" | "display_order" | "created_at">[];
  }>;
};

const ENTRY_EMBEDS = "electrolysis_entries(deleted_at), laser_entries(deleted_at)";

function loadElectrolysisRows(studioId: string, clientId: string): Promise<AreaRow[]>;
function loadElectrolysisRows(studioId: string, clientId: string, projection: "number"): Promise<MinutesRow[]>;
async function loadElectrolysisRows(
  studioId: string,
  clientId: string,
  projection: "full" | "number" = "full",
): Promise<MinutesRow[]> {
  const supabase = await createClient();
  const sessions = supabase.from("sessions");
  const query = projection === "number"
    ? sessions.select(`id, started_at, blocks:session_blocks(minutes_performed, deleted_at), ${ENTRY_EMBEDS}`)
    : sessions.select(`id, started_at, studio_id, blocks:session_blocks(block_name, primary_area, minutes_performed, deleted_at, structured_areas:session_block_areas(id, area, display_order, created_at)), ${ENTRY_EMBEDS}`);
  const { data, error } = await query
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("modality", "electrolysis")
    .is("deleted_at", null)
    .order("started_at", { ascending: false });
  if (error) {
    throw new Error(`Failed to load sessions for treatment time: ${dbErrorCode(error)}`);
  }
  return (data ?? []).map((r) => ({
    ...r,
    blocks: (r.blocks ?? []).filter((b) => b.deleted_at == null),
  }));
}

function sumMinutesForRow(row: MinutesRow): number {
  return row.blocks.reduce((acc, b) => acc + (b.minutes_performed ?? 0), 0);
}

export async function getTotalTreatmentTime(
  studioId: string,
  clientId: string,
): Promise<TotalTreatmentTime> {
  const all = await loadElectrolysisRows(studioId, clientId);
  const counted = countedSessionIds(all);
  const rows = all.filter((r) => counted.has(r.id));
  let totalMinutes = 0;
  for (const r of rows) totalMinutes += sumMinutesForRow(r);
  const lastSessionAt = rows.length > 0 ? rows[0].started_at : null;
  return {
    totalMinutes,
    sessionCount: rows.length,
    lastSessionAt,
  };
}

export async function getTreatmentTimeByArea(
  studioId: string,
  clientId: string,
): Promise<AreaBreakdownRow[]> {
  const rows = await loadElectrolysisRows(studioId, clientId);
  return buildAreaMinutesBreakdown(rows.flatMap((r) => r.blocks));
}

export async function getTreatmentGoal(
  studioId: string,
  clientId: string,
): Promise<TreatmentGoal | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("treatment_goals")
    .select("*")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load treatment goal: ${dbErrorCode(error)}`);
  return (data ?? null) as TreatmentGoal | null;
}

export async function getSessionNumberForClient(
  studioId: string,
  clientId: string,
  sessionId: string,
): Promise<SessionRunningTotal | null> {
  const rows = await loadElectrolysisRows(studioId, clientId, "number");
  const counted = countedSessionIds(rows, { chartedAnchorId: sessionId });
  const ascending = [...rows].reverse();
  let totalMinutesBefore = 0;
  let index = 0;
  for (const r of ascending) {
    if (!counted.has(r.id)) continue;
    index += 1;
    if (r.id === sessionId) {
      return { sessionNumber: index, totalMinutesBefore };
    }
    totalMinutesBefore += sumMinutesForRow(r);
  }
  return null;
}

export async function getActualMinutesForPlans(
  studioId: string,
  planIds: ReadonlyArray<string>,
): Promise<Map<string, { minutes: number; sessionCount: number }>> {
  const result = new Map<string, { minutes: number; sessionCount: number }>();
  for (const id of planIds) {
    result.set(id, { minutes: 0, sessionCount: 0 });
  }
  if (planIds.length === 0) return result;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("sessions")
    .select(
      `id, client_id, started_at, treatment_plan_id, blocks:session_blocks(minutes_performed, deleted_at), ${ENTRY_EMBEDS}`,
    )
    .eq("studio_id", studioId)
    .in("treatment_plan_id", planIds as string[])
    .eq("modality", "electrolysis")
    .is("deleted_at", null);
  if (error) {
    throw new Error(
      `Failed to load actual minutes for plans: ${dbErrorCode(error)}`,
    );
  }

  type PlanRow = {
    id: string;
    client_id: string;
    started_at: string;
    treatment_plan_id: string | null;
    blocks: Array<{
      minutes_performed: number | null;
      deleted_at: string | null;
    }>;
    electrolysis_entries?: Array<{ deleted_at: string | null }> | null;
    laser_entries?: Array<{ deleted_at: string | null }> | null;
  };
  const planRows = (data ?? []) as unknown as PlanRow[];
  const counted = await countedPlanSessionIds(studioId, planRows);
  for (const r of planRows) {
    if (!r.treatment_plan_id) continue;
    const cur = result.get(r.treatment_plan_id);
    if (!cur) continue;
    if (!counted.has(r.id)) continue;
    cur.sessionCount += 1;
    for (const b of r.blocks ?? []) {
      if (b.deleted_at != null) continue;
      cur.minutes += b.minutes_performed ?? 0;
    }
  }
  return result;
}

type CountRow = { id: string; client_id: string; started_at: string };

function countedPerClient(rows: ReadonlyArray<CountRow>): Set<string> {
  const byClient = new Map<string, CountRow[]>();
  for (const r of rows) {
    const list = byClient.get(r.client_id) ?? [];
    list.push(r);
    byClient.set(r.client_id, list);
  }
  const counted = new Set<string>();
  for (const list of byClient.values()) for (const id of countedSessionIds(list)) counted.add(id);
  return counted;
}

async function countedPlanSessionIds(
  studioId: string,
  planRows: ReadonlyArray<CountRow>,
): Promise<Set<string>> {
  const counted = countedPerClient(planRows);
  const uncertainClients = [...new Set(planRows.filter((r) => !counted.has(r.id)).map((r) => r.client_id))];
  const clientRows = await Promise.all(uncertainClients.map((clientId) => loadElectrolysisRows(studioId, clientId)));
  for (const rows of clientRows) for (const id of countedSessionIds(rows)) counted.add(id);
  return counted;
}

export async function getTreatmentTimeContextForEmail(
  studioId: string,
  clientId: string,
): Promise<EmailTreatmentTimeContext> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("sessions")
    .select(
      "id, started_at, blocks:session_blocks(minutes_performed, deleted_at)",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("modality", "electrolysis")
    .is("deleted_at", null);
  if (error) {
    throw new Error(`Failed to load treatment time context: ${dbErrorCode(error)}`);
  }
  let totalMinutes = 0;
  const rows = (data ?? []) as unknown as Array<{
    blocks: Array<{ minutes_performed: number | null; deleted_at: string | null }>;
  }>;
  for (const r of rows) {
    for (const b of r.blocks ?? []) {
      if (b.deleted_at != null) continue;
      totalMinutes += b.minutes_performed ?? 0;
    }
  }
  return { totalMinutes, sessionCount: rows.length };
}
