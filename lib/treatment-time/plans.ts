import type {
  TreatmentPlan,
  TreatmentPlanStage,
} from "@/lib/types/database";

function stageWeeks(stage: TreatmentPlanStage): number {
  return stage.stage_length_unit === "weeks"
    ? stage.stage_length_value
    : stage.stage_length_value * 4;
}

export function estimateStageVisits(stage: TreatmentPlanStage): number {
  const weeks = stageWeeks(stage);
  switch (stage.how_often_unit) {
    case "weekly":
      return weeks;
    case "every_2_weeks":
      return Math.ceil(weeks / 2);
    case "monthly":
      return stage.stage_length_unit === "months"
        ? stage.stage_length_value
        : Math.ceil(weeks / 4);
  }
}

export function estimateStageMinutes(stage: TreatmentPlanStage): number {
  return estimateStageVisits(stage) * stage.visit_length_minutes;
}

export function estimatePlanTotalVisits(
  stages: ReadonlyArray<TreatmentPlanStage>,
): number {
  return stages.reduce((acc, s) => acc + estimateStageVisits(s), 0);
}

export function estimatePlanTotalMinutes(
  stages: ReadonlyArray<TreatmentPlanStage>,
): number {
  return stages.reduce((acc, s) => acc + estimateStageMinutes(s), 0);
}

export type PlannedVsActualSource = "stages" | "override" | "none";

export type PlannedVsActual = {
  estimatedTotalMinutes: number | null;
  estimatedTotalVisits: number | null;
  actualLoggedMinutes: number;
  actualSessionCount: number;
  estimatedRemainingMinutes: number | null;
  plannedVsActualPercent: number | null;
  source: PlannedVsActualSource;
};

export function computePlannedVsActual(
  plan: Pick<TreatmentPlan, "treatment_goal_minutes_override">,
  stages: ReadonlyArray<TreatmentPlanStage>,
  actual: { minutes: number; sessionCount: number },
): PlannedVsActual {
  const stagesMinutes =
    stages.length > 0 ? estimatePlanTotalMinutes(stages) : 0;
  const stagesVisits = stages.length > 0 ? estimatePlanTotalVisits(stages) : 0;

  let estimatedTotalMinutes: number | null;
  let estimatedTotalVisits: number | null;
  let source: PlannedVsActualSource;

  if (plan.treatment_goal_minutes_override != null) {
    estimatedTotalMinutes = plan.treatment_goal_minutes_override;
    estimatedTotalVisits = null;
    source = "override";
  } else if (stages.length > 0) {
    estimatedTotalMinutes = stagesMinutes;
    estimatedTotalVisits = stagesVisits;
    source = "stages";
  } else {
    estimatedTotalMinutes = null;
    estimatedTotalVisits = null;
    source = "none";
  }

  const estimatedRemainingMinutes =
    estimatedTotalMinutes != null
      ? Math.max(estimatedTotalMinutes - actual.minutes, 0)
      : null;

  const plannedVsActualPercent =
    estimatedTotalMinutes != null && estimatedTotalMinutes > 0
      ? Math.min(
          Math.round((actual.minutes / estimatedTotalMinutes) * 100),
          100,
        )
      : null;

  return {
    estimatedTotalMinutes,
    estimatedTotalVisits,
    actualLoggedMinutes: actual.minutes,
    actualSessionCount: actual.sessionCount,
    estimatedRemainingMinutes,
    plannedVsActualPercent,
    source,
  };
}
