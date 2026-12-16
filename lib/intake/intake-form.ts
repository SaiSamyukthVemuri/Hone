import type { Question, Step } from "./questions";
import { studioQuestions, type StudioQuestion } from "./studio-questions";

export const SECTIONS = ["personal", "treatment", "medical", "skin", "acknowledgements"] as const;
export type SectionKey = (typeof SECTIONS)[number];
export const SECTION_STEP: Readonly<Record<SectionKey, number>> = { personal: 1, treatment: 2, medical: 3, skin: 4, acknowledgements: 5 };
export const MOVABLE_SECTIONS: ReadonlyArray<SectionKey> = ["treatment", "medical", "skin"];
export const STUDIO_QUESTION_SECTIONS: ReadonlyArray<SectionKey> = ["personal", "treatment", "medical", "skin"];
export const FIXED_SECTION_REASON: Partial<Record<SectionKey, string>> = {
  personal: "Stays first so contact details can be filled in from booking.",
  acknowledgements: "Stays last so clients confirm only after answering.",
};

export type Change = "label" | "hide" | "required" | "move";
export type QuestionPolicy = { changes: ReadonlyArray<Change> } | { locked: string };

const ALL: ReadonlyArray<Change> = ["label", "hide", "required", "move"];
const IDENTITY = "Identity and contact details, filled in from booking.";
const EMERGENCY = "Needed to reach someone in an emergency.";
const MEDICINES = "Medicines and conditions decide whether treatment is safe.";
const ALLERGY = "Allergy safety screening before treatment.";
const SKIN_FLAG = "Raises a review flag before treatment.";
const FITZPATRICK = "All ten answers set the Fitzpatrick skin type.";
const ATTESTATION = "The client confirms this personally.";

export const STANDARD_QUESTION_POLICY: Readonly<Record<string, QuestionPolicy>> = Object.freeze({
  legal_name: { locked: IDENTITY },
  preferred_name: { changes: ALL },
  pronouns: { changes: ALL },
  date_of_birth: { locked: IDENTITY },
  phone: { locked: IDENTITY },
  email: { locked: IDENTITY },
  address: { changes: ALL },
  emergency_contact_name: { locked: EMERGENCY },
  emergency_contact_phone: { locked: EMERGENCY },
  referral_source: { changes: ALL },
  areas_of_concern: { changes: ["label", "move"] },
  hair_growth_duration: { changes: ALL },
  had_electrolysis: { changes: ALL },
  other_methods: { changes: ALL },
  outcome_hoped: { changes: ALL },
  taking_prescriptions: { locked: MEDICINES },
  medications_list: { locked: MEDICINES },
  medical_conditions: { locked: MEDICINES },
  has_allergies: { locked: ALLERGY },
  metal_allergy: { locked: ALLERGY },
  latex_allergy: { locked: ALLERGY },
  anesthetic_allergy: { locked: ALLERGY },
  skin_sensitivity: { changes: ALL },
  scarring_tendency: { locked: SKIN_FLAG },
  recent_sun: { locked: SKIN_FLAG },
  recent_self_tanner: { locked: SKIN_FLAG },
  regular_spf_use: { changes: ALL },
  cold_sore_tendency: { locked: SKIN_FLAG },
  skin_sensitizing_products: { locked: SKIN_FLAG },
  current_skin_issues: { locked: SKIN_FLAG },
  fitz_eye_color: { locked: FITZPATRICK },
  fitz_natural_hair_color: { locked: FITZPATRICK },
  fitz_skin_color_unexposed: { locked: FITZPATRICK },
  fitz_freckles_unexposed: { locked: FITZPATRICK },
  fitz_sun_too_long: { locked: FITZPATRICK },
  fitz_tan_degree: { locked: FITZPATRICK },
  fitz_tan_speed: { locked: FITZPATRICK },
  fitz_face_sun_reaction: { locked: FITZPATRICK },
  fitz_last_sun_exposure: { locked: FITZPATRICK },
  fitz_area_sun_exposure: { locked: FITZPATRICK },
  hair_color_in_treatment_area: { changes: ALL },
  hair_texture_in_treatment_area: { changes: ALL },
  ack_not_a_substitute: { locked: ATTESTATION },
  ack_accurate: { locked: ATTESTATION },
  ack_understands_risk: { locked: ATTESTATION },
  ack_will_update: { locked: ATTESTATION },
});

export function allows(key: string, change: Change): boolean {
  const policy = STANDARD_QUESTION_POLICY[key];
  return !!policy && "changes" in policy && policy.changes.includes(change);
}

export type StandardItem = { key: string; label?: string; required?: boolean; hidden?: true };
export type FormItem = StandardItem | StudioQuestion;
export type IntakeFormDefinition = {
  schema_version: 3;
  base_version: string;
  catalogue_version: string;
  section_order: SectionKey[];
  questions: Partial<Record<SectionKey, FormItem[]>>;
};
export type IntakeStep = Step & { section: SectionKey };

export const FORM_VERSION = /^form_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const STANDARD_FORM_VERSION = "standard";
const MAX_LABEL = 200;

export function standardDefinition(baseVersion: string): IntakeFormDefinition {
  return { schema_version: 3, base_version: baseVersion, catalogue_version: STANDARD_FORM_VERSION, section_order: [...SECTIONS], questions: {} };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStudioKey = (key: unknown) => typeof key === "string" && key.startsWith("studio_");
const rootOf = (q: Question, byKey: Map<string, Question>): Question => {
  let node = q;
  for (let depth = 0; node.conditional && depth < 10; depth++) node = byKey.get(node.conditional.whenKey) ?? node;
  return node;
};

export function topLevelKeys(step: Step): string[] {
  return step.questions.filter(q => !q.conditional).map(q => q.key);
}

function validLabel(label: unknown): label is string {
  return typeof label === "string" && label.trim().length > 0 && label.length <= MAX_LABEL && !/[\r\n\u2028\u2029]/.test(label);
}

function standardQuestion(item: Record<string, unknown>, base: Question): Question | "hidden" | null {
  const extra = Object.keys(item).filter(k => k !== "key");
  if (extra.some(k => !["label", "required", "hidden"].includes(k))) return null;
  let q: Question = base;
  if ("label" in item) {
    if (!allows(base.key, "label") || !validLabel(item.label)) return null;
    q = { ...q, label: item.label.trim() };
  }
  if ("required" in item) {
    if (!allows(base.key, "required") || typeof item.required !== "boolean") return null;
    q = { ...q, required: item.required };
  }
  if ("hidden" in item) {
    if (!allows(base.key, "hide") || item.hidden !== true) return null;
    return "hidden";
  }
  return q;
}

function lockedOrderKept(items: ReadonlyArray<{ key: string }>, baseKeys: ReadonlyArray<string>): boolean {
  const locked = (keys: ReadonlyArray<string>) => keys.filter(k => !allows(k, "move"));
  const expected = locked(baseKeys);
  const actual = locked(items.map(i => i.key).filter(k => !isStudioKey(k)));
  return expected.length === actual.length && expected.every((k, i) => actual[i] === k);
}

export function buildIntakeForm(value: unknown, baseSteps: ReadonlyArray<Step>): IntakeStep[] | null {
  if (!isRecord(value) || Object.keys(value).length !== 5 || value.schema_version !== 3) return null;
  const { catalogue_version: version, section_order: order, questions } = value;
  if (typeof version !== "string" || !(version === STANDARD_FORM_VERSION || FORM_VERSION.test(version))) return null;
  if (!Array.isArray(order) || order.length !== SECTIONS.length || new Set(order).size !== SECTIONS.length ||
    order[0] !== "personal" || order[order.length - 1] !== "acknowledgements" ||
    !order.every(s => (SECTIONS as ReadonlyArray<unknown>).includes(s))) return null;
  if (!isRecord(questions) || Object.keys(questions).some(s => !(STUDIO_QUESTION_SECTIONS as ReadonlyArray<string>).includes(s))) return null;

  const studio: unknown[] = [];
  const steps: IntakeStep[] = [];
  for (const [index, section] of (order as SectionKey[]).entries()) {
    const base = baseSteps.find(s => s.id === SECTION_STEP[section]);
    if (!base) return null;
    const byKey = new Map(base.questions.map(q => [q.key, q]));
    const baseKeys = topLevelKeys(base);
    const listed = questions[section];
    const items: unknown[] = listed === undefined ? baseKeys.map(key => ({ key })) : listed as unknown[];
    if (!Array.isArray(items)) return null;
    const standardKeys = items.filter(i => isRecord(i) && !isStudioKey(i.key)).map(i => (i as { key: unknown }).key);
    if (standardKeys.length !== baseKeys.length || new Set(standardKeys).size !== baseKeys.length ||
      !standardKeys.every(k => typeof k === "string" && baseKeys.includes(k))) return null;
    if (!lockedOrderKept(items as { key: string }[], baseKeys)) return null;

    const resolved: Question[] = [];
    for (const item of items) {
      if (!isRecord(item)) return null;
      if (isStudioKey(item.key)) {
        const parsed = studioQuestions([item]);
        if (!parsed) return null;
        studio.push(item);
        resolved.push(parsed[0]);
        continue;
      }
      const root = byKey.get(item.key as string)!;
      const q = standardQuestion(item, root);
      if (q === null) return null;
      if (q === "hidden") continue;
      resolved.push(q, ...base.questions.filter(child => child.conditional && rootOf(child, byKey).key === root.key));
    }
    steps.push({ ...base, id: index + 1, section, questions: resolved });
  }
  if (studio.length > 0 && !studioQuestions(studio)) return null;
  return steps;
}
