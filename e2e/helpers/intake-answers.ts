import { INTAKE_STEPS, type Question } from "@/lib/intake/questions";

export const SYNTHETIC_INTAKE_EMAIL = "intake-client@harness.local";
export const SYNTHETIC_DATE_OF_BIRTH = "1990-01-01";

// A value the intake's own client check accepts for each question type, so a seeded draft can be submitted.
export function validIntakeAnswer(q: Question): unknown {
  if (q.type === "multi_select") return [q.options?.[0]?.value ?? "x"];
  if (q.type === "checkbox") return true;
  if (q.type === "single_select") return q.options?.[0]?.value ?? "x";
  if (q.type === "yes_no") return "no";
  if (q.type === "date") return SYNTHETIC_DATE_OF_BIRTH;
  if (q.key === "email") return SYNTHETIC_INTAKE_EMAIL;
  return "provided";
}

// Every required, unconditional answer; conditional questions stay unanswered, as hidden is not missing.
export function answeredQuestionnaire(skip: (q: Question) => boolean = () => false): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const step of INTAKE_STEPS) {
    for (const q of step.questions) {
      if (!q.required || q.conditional || skip(q)) continue;
      out[q.key] = validIntakeAnswer(q);
    }
  }
  return out;
}
