import type {
  TreatmentPlanStageHowOftenUnit,
  TreatmentPlanStageLengthUnit,
} from "@/lib/types/database";

export type FixedStageDefault = {
  name: string;
  description: string;
  howOftenUnit: TreatmentPlanStageHowOftenUnit;
  visitLengthMinutes: number;
  stageLengthValue: number;
  stageLengthUnit: TreatmentPlanStageLengthUnit;
};

export const DEFAULT_PLAN_STAGES: ReadonlyArray<FixedStageDefault> = [
  {
    name: "Clearing",
    description: "First pass through the treatment area.",
    howOftenUnit: "weekly",
    visitLengthMinutes: 15,
    stageLengthValue: 3,
    stageLengthUnit: "months",
  },
  {
    name: "Control",
    description: "Follow-up visits for regrowth after clearing.",
    howOftenUnit: "every_2_weeks",
    visitLengthMinutes: 15,
    stageLengthValue: 6,
    stageLengthUnit: "months",
  },
  {
    name: "Maintenance",
    description: "Short, spaced-out visits to finish the remaining hairs.",
    howOftenUnit: "monthly",
    visitLengthMinutes: 15,
    stageLengthValue: 6,
    stageLengthUnit: "months",
  },
];

export const FIXED_STAGE_NAMES: ReadonlyArray<string> = DEFAULT_PLAN_STAGES.map(
  (s) => s.name,
);

export function descriptionForStage(name: string | null): string | null {
  return DEFAULT_PLAN_STAGES.find((s) => s.name === name)?.description ?? null;
}

export function isFixedStageSet(
  stages: ReadonlyArray<{ name: string | null }>,
): boolean {
  if (stages.length !== FIXED_STAGE_NAMES.length) return false;
  return FIXED_STAGE_NAMES.every((n, i) => stages[i]?.name === n);
}
