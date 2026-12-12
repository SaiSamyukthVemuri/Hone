import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { buildAreaMinutesBreakdown } from "./area-bucket";
import type { TreatmentGoal } from "@/lib/types/database";
import type {
  AreaBreakdownRow,
  EmailTreatmentTimeContext,
  SessionRunningTotal,
  TotalTreatmentTime,
} from "./format";
import { dbErrorCode } from "@/lib/logging/error-class";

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

type Row = {
  id: string;
  started_at: string;
  studio_id: string;
  blocks: Array<{
    block_name: string | null;
    primary_area: string | null;
    minutes_performed: number | null;
    deleted_at: string | null;
    structured_areas: Array<{
      area: string;
      display_order: number | null;
      created_at: string | null;
      id: string | null;
    }> | null;
  }>;
};

async function loadElectrolysisRows(
  studioId: string,
  clientId: string,
): Promise<Row[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("sessions")
    .select(
      "id, started_at, studio_id, blocks:session_blocks(block_name, primary_area, minutes_performed, deleted_at, structured_areas:session_block_areas(id, area, display_order, created_at))",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("modality", "electrolysis")
    .is("deleted_at", null)
    .order("started_at", { ascending: false });
  if (error) {
    throw new Error(`Failed to load sessions for treatment time: ${dbErrorCode(error)}`);
  }
  return ((data ?? []) as unknown as Row[]).map((r) => ({
    ...r,
    blocks: (r.blocks ?? []).filter((b) => b.deleted_at == null),
  }));
}

function sumMinutesForRow(row: Row): number {
  return row.blocks.reduce((acc, b) => acc + (b.minutes_performed ?? 0), 0);
}

export async function getTotalTreatmentTime(
  studioId: string,
  clientId: string,
): Promise<TotalTreatmentTime> {
  // Constraint: an empty chart is not a treatment, so it is not counted.
  const rows = (await loadElectrolysisRows(studioId, clientId)).filter((r) => r.blocks.length > 0);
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
  const rows = await loadElectrolysisRows(studioId, clientId);
  const ascending = [...rows].reverse();
  let totalMinutesBefore = 0;
  let index = 0;
  for (const r of ascending) {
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
      "id, treatment_plan_id, blocks:session_blocks(minutes_performed, deleted_at)",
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

  type Row = {
    id: string;
    treatment_plan_id: string | null;
    blocks: Array<{
      minutes_performed: number | null;
      deleted_at: string | null;
    }>;
  };
  for (const r of (data ?? []) as unknown as Row[]) {
    if (!r.treatment_plan_id) continue;
    const cur = result.get(r.treatment_plan_id);
    if (!cur) continue;
    if (!(r.blocks ?? []).some((b) => b.deleted_at == null)) continue;
    cur.sessionCount += 1;
    for (const b of r.blocks ?? []) {
      if (b.deleted_at != null) continue;
      cur.minutes += b.minutes_performed ?? 0;
    }
  }
  return result;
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
  const rows = ((data ?? []) as unknown as Array<{
    blocks: Array<{ minutes_performed: number | null; deleted_at: string | null }>;
  }>).filter((r) => (r.blocks ?? []).some((b) => b.deleted_at == null));
  for (const r of rows) {
    for (const b of r.blocks ?? []) {
      if (b.deleted_at != null) continue;
      totalMinutes += b.minutes_performed ?? 0;
    }
  }
  return { totalMinutes, sessionCount: rows.length };
}
