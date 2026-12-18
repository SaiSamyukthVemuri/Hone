import type { Step } from "./questions";
import { studioQuestions, type StudioQuestion } from "./studio-questions";
import {
  SECTIONS, SECTION_STEP, STUDIO_QUESTION_SECTIONS, standardDefinition, topLevelKeys,
  type FormItem, type IntakeFormDefinition, type SectionKey, type StandardItem,
} from "./intake-form";

export type EditableForm = { section_order: SectionKey[]; questions: Record<SectionKey, FormItem[]> };

export const isStudioItem = (item: FormItem): item is StudioQuestion => item.key.startsWith("studio_");

function defaults(baseSteps: ReadonlyArray<Step>, section: SectionKey): FormItem[] {
  return topLevelKeys(baseSteps.find(s => s.id === SECTION_STEP[section])!).map(key => ({ key }));
}

export function editableForm(current: unknown, baseSteps: ReadonlyArray<Step>): EditableForm {
  const form: EditableForm = {
    section_order: [...SECTIONS],
    questions: Object.fromEntries(SECTIONS.map(s => [s, defaults(baseSteps, s)])) as Record<SectionKey, FormItem[]>,
  };
  if (!current || typeof current !== "object") return form;
  const row = current as Record<string, unknown>;
  if (row.schema_version === 2) {
    form.questions.treatment = [...form.questions.treatment, ...(studioQuestions(row.studio_questions) ?? [])];
    return form;
  }
  if (row.schema_version === 3) {
    form.section_order = [...(row.section_order as SectionKey[])];
    for (const [section, items] of Object.entries(row.questions as Record<string, FormItem[]>)) {
      form.questions[section as SectionKey] = items.map(item => ({ ...item }));
    }
  }
  return form;
}

const isDefault = (items: ReadonlyArray<FormItem>, base: ReadonlyArray<FormItem>) =>
  items.length === base.length && items.every((item, i) => Object.keys(item).length === 1 && item.key === base[i].key);

export function definitionOf(form: EditableForm, baseVersion: string, version: string, baseSteps: ReadonlyArray<Step>): IntakeFormDefinition {
  const questions: Partial<Record<SectionKey, FormItem[]>> = {};
  for (const section of STUDIO_QUESTION_SECTIONS) {
    const items = form.questions[section].map(item => isStudioItem(item) ? { ...item, label: item.label.trim() } : tidy(item));
    if (!isDefault(items, defaults(baseSteps, section))) questions[section] = items;
  }
  return { ...standardDefinition(baseVersion), catalogue_version: version, section_order: [...form.section_order], questions };
}

function tidy(item: StandardItem): StandardItem {
  const next: StandardItem = { key: item.key };
  if (item.label !== undefined) next.label = item.label.trim();
  if (item.required !== undefined) next.required = item.required;
  if (item.hidden) next.hidden = true;
  return next;
}

function standardShape(items: ReadonlyArray<FormItem>): string[] {
  const shape = items.map(item => isStudioItem(item) ? "studio" : JSON.stringify(tidy(item)));
  while (shape.at(-1) === "studio") shape.pop();
  return shape.filter((token, i) => token !== "studio" || shape[i - 1] !== "studio");
}

export function onlyStudioQuestionsChanged(form: EditableForm, reference: EditableForm): boolean {
  if (form.section_order.some((s, i) => s !== reference.section_order[i])) return false;
  return STUDIO_QUESTION_SECTIONS.every(section => {
    const items = form.questions[section];
    const ref = reference.questions[section];
    if (section !== "treatment" && JSON.stringify(items.filter(isStudioItem)) !== JSON.stringify(ref.filter(isStudioItem))) return false;
    const [mine, theirs] = [standardShape(items), standardShape(ref)];
    return mine.length === theirs.length && mine.every((token, i) => token === theirs[i]);
  });
}

export function restoreDefaults(form: EditableForm, baseSteps: ReadonlyArray<Step>): EditableForm {
  return {
    section_order: [...SECTIONS],
    questions: Object.fromEntries(SECTIONS.map(s => [s, [...defaults(baseSteps, s), ...form.questions[s].filter(isStudioItem)]])) as Record<SectionKey, FormItem[]>,
  };
}
