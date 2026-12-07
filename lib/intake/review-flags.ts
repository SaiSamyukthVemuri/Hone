import {
  NONE_VALUE,
  getOptionLabel,
  getQuestionLabel, INTAKE_STEPS, type Step,
} from "@/lib/intake/questions";

export type IntakeReviewLevel = "authorization" | "review" | "precaution";

export type IntakeReviewFlag = {
  id: string;
  level: IntakeReviewLevel;
  wording: string;
  category: string;
  basis: string;
  badges: IntakeModality[];
};

export type IntakeModality =
  | "thermolysis"
  | "galvanic"
  | "authorization"
  | "authorization_depends"
  | "precaution"
  | "review";

export const MODALITY_WORDING: Record<IntakeModality, string> = {
  thermolysis: "Review before thermolysis",
  galvanic: "Review before continuous/galvanic current",
  authorization: "Medical authorization may be required",
  authorization_depends: "Authorization depends on practitioner review",
  precaution: "Precaution noted",
  review: "Review before treatment",
};

export const LEVEL_WORDING: Record<IntakeReviewLevel, string> = {
  authorization: "Medical authorization may be required",
  review: "Review before treatment",
  precaution: "Precaution noted",
};

const LEVEL_ORDER: Record<IntakeReviewLevel, number> = {
  authorization: 0,
  review: 1,
  precaution: 2,
};

const MODALITY_ORDER: ReadonlyArray<IntakeModality> = [
  "authorization",
  "authorization_depends",
  "thermolysis",
  "galvanic",
  "review",
  "precaution",
];

const LEVEL_FALLBACK_MODALITY: Record<IntakeReviewLevel, IntakeModality> = {
  authorization: "authorization",
  review: "review",
  precaution: "precaution",
};

const CHART_MODALITIES: Record<string, ReadonlyArray<IntakeModality>> = {
  "medical_conditions:heart": ["galvanic", "authorization"],
  "medical_conditions:pacemaker": ["galvanic", "authorization"],
  "medical_conditions:pregnancy": ["galvanic", "authorization"],
  "medical_conditions:epilepsy": ["galvanic", "authorization"],
  "medical_conditions:cancer": ["galvanic", "authorization"],
  "medical_conditions:blood_borne": ["thermolysis", "galvanic"],
  "medical_conditions:diabetes": [
    "thermolysis",
    "galvanic",
    "authorization",
    "precaution",
  ],
  "medications_list:blood_thinners": ["authorization", "precaution"],
};

function badgesFor(id: string, level: IntakeReviewLevel): IntakeModality[] {
  const base = CHART_MODALITIES[id] ?? [LEVEL_FALLBACK_MODALITY[level]];
  return MODALITY_ORDER.filter((m) => base.includes(m));
}

type Rule =
  | {
      kind: "multi";
      questionKey: string;
      optionValue: string;
      level: IntakeReviewLevel;
      label?: string;
    }
  // single_select: triggers when responses[questionKey] === optionValue.
  | {
      kind: "single";
      questionKey: string;
      optionValue: string;
      level: IntakeReviewLevel;
      label?: string;
    }
  // yes_no: triggers when responses[questionKey] === "yes".
  | {
      kind: "yes";
      questionKey: string;
      level: IntakeReviewLevel;
      label: string;
    };

const RULES: ReadonlyArray<Rule> = [
  { kind: "multi", questionKey: "medical_conditions", optionValue: "pacemaker", level: "authorization" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "heart", level: "authorization" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "pregnancy", level: "authorization" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "cancer", level: "authorization" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "metal_implants", level: "review" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "recent_surgery", level: "review" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "epilepsy", level: "review" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "diabetes", level: "precaution" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "thyroid", level: "precaution" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "pcos", level: "precaution" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "lupus_autoimmune", level: "precaution" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "blood_borne", level: "precaution" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "skin_condition", level: "precaution" },
  { kind: "multi", questionKey: "medical_conditions", optionValue: "other", level: "review", label: "Other medical condition noted" },

  { kind: "multi", questionKey: "medications_list", optionValue: "accutane", level: "review" },
  { kind: "multi", questionKey: "medications_list", optionValue: "blood_thinners", level: "precaution" },
  { kind: "multi", questionKey: "medications_list", optionValue: "topical_retinoid", level: "precaution" },
  { kind: "multi", questionKey: "medications_list", optionValue: "steroids", level: "precaution" },
  { kind: "multi", questionKey: "medications_list", optionValue: "immunosuppressants", level: "precaution" },
  { kind: "multi", questionKey: "medications_list", optionValue: "acne_meds", level: "precaution" },
  { kind: "multi", questionKey: "medications_list", optionValue: "antibiotics", level: "precaution" },
  { kind: "multi", questionKey: "medications_list", optionValue: "hormone_therapy", level: "precaution" },

  { kind: "single", questionKey: "scarring_tendency", optionValue: "easily", level: "review", label: "Tendency to scar or keloid" },
  { kind: "yes", questionKey: "active_cold_sore", level: "review", label: "Active cold sore in treatment area" },
  { kind: "yes", questionKey: "recent_sun", level: "review", label: "Recent sun exposure, sunburn, or tanning" },
  { kind: "yes", questionKey: "skin_sensitizing_products", level: "review", label: "Recent skin-sensitizing products near treatment area" },
  { kind: "yes", questionKey: "current_skin_issues", level: "review", label: "Current skin issues in treatment area" },
  { kind: "yes", questionKey: "recent_self_tanner", level: "precaution", label: "Recent self-tanner use" },
  { kind: "yes", questionKey: "cold_sore_tendency", level: "precaution", label: "Cold sore tendency (treatment area)" },
];

function multiHas(value: unknown, optionValue: string): boolean {
  return (
    Array.isArray(value) &&
    optionValue !== NONE_VALUE &&
    value.some((v) => typeof v === "string" && v === optionValue)
  );
}

function basisLine(questionKey: string, answerLabel: string, steps: ReadonlyArray<Step>): string {
  return `Based on intake response: ${getQuestionLabel(questionKey, steps)}, ${answerLabel}`;
}

export function deriveIntakeReviewFlags(
  responses: Record<string, unknown> | null | undefined,
  steps: ReadonlyArray<Step> = INTAKE_STEPS,
): IntakeReviewFlag[] {
  if (!responses || typeof responses !== "object") return [];
  const flags: Array<Omit<IntakeReviewFlag, "badges">> = [];

  for (const rule of RULES) {
    if (rule.kind === "multi") {
      if (!multiHas(responses[rule.questionKey], rule.optionValue)) continue;
      const answerLabel = getOptionLabel(rule.questionKey, rule.optionValue, steps);
      flags.push({
        id: `${rule.questionKey}:${rule.optionValue}`,
        level: rule.level,
        wording: LEVEL_WORDING[rule.level],
        category: rule.label ?? answerLabel,
        basis: basisLine(rule.questionKey, answerLabel, steps),
      });
    } else if (rule.kind === "single") {
      if (responses[rule.questionKey] !== rule.optionValue) continue;
      const answerLabel = getOptionLabel(rule.questionKey, rule.optionValue, steps);
      flags.push({
        id: `${rule.questionKey}:${rule.optionValue}`,
        level: rule.level,
        wording: LEVEL_WORDING[rule.level],
        category: rule.label ?? answerLabel,
        basis: basisLine(rule.questionKey, answerLabel, steps),
      });
    } else {
      if (responses[rule.questionKey] !== "yes") continue;
      flags.push({
        id: `${rule.questionKey}:yes`,
        level: rule.level,
        wording: LEVEL_WORDING[rule.level],
        category: rule.label,
        basis: basisLine(rule.questionKey, "Yes", steps),
      });
    }
  }

  return flags
    .map((f) => ({ ...f, badges: badgesFor(f.id, f.level) }))
    .sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}
