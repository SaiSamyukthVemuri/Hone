import { createClient } from "@/lib/supabase/server";
import { getActualMinutesForPlans } from "@/lib/treatment-time/queries";
import type {
  Session,
  TreatmentPlan,
  TreatmentPlanStage,
} from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

export type TreatmentPlanWithCount = TreatmentPlan & {
  attached_count: number;
};

export type TreatmentPlanWithStages = TreatmentPlanWithCount & {
  stages: TreatmentPlanStage[];
  actual_logged_minutes: number;
  actual_session_count: number;
};

async function loadClientPlans(studioId: string, clientId: string) {
  const supabase = await createClient();

  const { data: plans, error: plansErr } = await supabase
    .from("treatment_plans")
    .select("*")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .order("status", { ascending: true })
    .order("created_at", { ascending: false });
  if (plansErr) throw new Error(`Failed to load plans: ${dbErrorCode(plansErr)}`);

  const rows = (plans ?? []) as TreatmentPlan[];
  if (rows.length === 0) return null;

  const ids = rows.map((p) => p.id);
  const attachedSessions = supabase
    .from("sessions")
    .select("treatment_plan_id")
    .eq("studio_id", studioId)
    .in("treatment_plan_id", ids)
    .is("deleted_at", null);

  return { supabase, rows, ids, attachedSessions };
}

function attachedCounts(result: {
  data: Pick<Session, "treatment_plan_id">[] | null;
  error: unknown;
}) {
  if (result.error) {
    throw new Error(`Failed to load plan counts: ${dbErrorCode(result.error)}`);
  }
  const counts = new Map<string, number>();
  for (const { treatment_plan_id: id } of result.data ?? []) {
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export async function getTreatmentPlansWithCountsForClient(
  studioId: string,
  clientId: string,
): Promise<TreatmentPlanWithCount[]> {
  const plans = await loadClientPlans(studioId, clientId);
  if (!plans) return [];
  const counts = attachedCounts(await plans.attachedSessions);
  return plans.rows.map((p) => ({ ...p, attached_count: counts.get(p.id) ?? 0 }));
}

export async function getTreatmentPlansForClient(
  studioId: string,
  clientId: string,
): Promise<TreatmentPlanWithStages[]> {
  const plans = await loadClientPlans(studioId, clientId);
  if (!plans) return [];
  const { supabase, rows, ids, attachedSessions } = plans;

  const [sessionsRes, stagesRes, actualsByPlan] = await Promise.all([
    attachedSessions,
    supabase
      .from("treatment_plan_stages")
      .select("*")
      .eq("studio_id", studioId)
      .in("plan_id", ids)
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true }),
    getActualMinutesForPlans(studioId, ids),
  ]);

  const counts = attachedCounts(sessionsRes);
  if (stagesRes.error) {
    throw new Error(`Failed to load plan stages: ${dbErrorCode(stagesRes.error)}`);
  }

  const stagesByPlan = new Map<string, TreatmentPlanStage[]>();
  for (const stage of (stagesRes.data ?? []) as TreatmentPlanStage[]) {
    const arr = stagesByPlan.get(stage.plan_id) ?? [];
    arr.push(stage);
    stagesByPlan.set(stage.plan_id, arr);
  }

  return rows.map((p) => {
    const actual = actualsByPlan.get(p.id) ?? { minutes: 0, sessionCount: 0 };
    return {
      ...p,
      attached_count: counts.get(p.id) ?? 0,
      stages: stagesByPlan.get(p.id) ?? [],
      actual_logged_minutes: actual.minutes,
      actual_session_count: actual.sessionCount,
    };
  });
}

export async function getActiveTreatmentPlansForClient(
  studioId: string,
  clientId: string,
): Promise<TreatmentPlan[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("treatment_plans")
    .select("*")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("status", "active")
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Failed to load active plans: ${dbErrorCode(error)}`);
  return (data ?? []) as TreatmentPlan[];
}

export async function getTreatmentPlanWithCount(
  studioId: string,
  planId: string,
): Promise<TreatmentPlanWithCount | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("treatment_plans")
    .select("*")
    .eq("studio_id", studioId)
    .eq("id", planId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load plan: ${dbErrorCode(error)}`);
  if (!data) return null;

  const { count, error: countErr } = await supabase
    .from("sessions")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studioId)
    .eq("treatment_plan_id", planId)
    .is("deleted_at", null);
  if (countErr) {
    throw new Error(`Failed to load plan count: ${dbErrorCode(countErr)}`);
  }
  return { ...(data as TreatmentPlan), attached_count: count ?? 0 };
}
