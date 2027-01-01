import { ALL_QUESTION_KEYS, INTAKE_STEPS, type Question, type Step } from "./questions";

type Field = {
  key: string;
  label: string;
  type: "short_text" | "long_text" | "yes_no" | "date";
  required: boolean;
  showIf?: { key: string; answer: "yes" | "no" };
};

export type SpecialtySupplement = {
  specialty: string;
  revision: number;
  title: string;
  fields: readonly Field[];
};

const identifier = /^[a-z][a-z0-9_]{0,39}$/;

export function compileSupplement(template: SpecialtySupplement) {
  const { specialty, revision, fields } = template;
  const title = template.title.trim();
  if (!identifier.test(specialty) || !Number.isSafeInteger(revision) || revision < 1 ||
      !title || !fields.length) throw new Error("Invalid supplement");

  const prefix = "supplement_" + specialty + "_v" + revision + "_";
  const prior = new Map<string, Question>();
  const questions: Question[] = [];
  for (const field of fields) {
    const key = prefix + field.key;
    if (!identifier.test(field.key) || prior.has(field.key) || ALL_QUESTION_KEYS.includes(key) ||
        !field.label.trim() || typeof field.required !== "boolean" ||
        !["short_text", "long_text", "yes_no", "date"].includes(field.type)) {
      throw new Error("Invalid supplemental question");
    }
    const question: Question = {
      key, label: field.label.trim(), type: field.type, required: field.required,
    };
    if (field.showIf !== undefined) {
      const parent = prior.get(field.showIf.key);
      const answer = field.showIf.answer;
      if (parent?.type !== "yes_no" || (answer !== "yes" && answer !== "no")) {
        throw new Error("Conditions require an earlier yes/no field in this supplement");
      }
      question.conditional = { whenKey: parent.key, whenEquals: [answer] };
    }
    prior.set(field.key, question);
    questions.push(question);
  }

  const step: Step = {
    id: 1 + Math.max(...INTAKE_STEPS.map(item => item.id)),
    shortLabel: title, title, questions,
  };
  return { specialty, revision, step };
}
