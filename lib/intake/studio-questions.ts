import type { Question, Step } from "./questions";

export type StudioQuestion = Pick<Question, "key" | "label"> & {
  type: "short_text" | "long_text" | "yes_no";
  required: boolean;
};

export const MAX_STUDIO_QUESTIONS = 12;
export const MAX_PROMPT_LENGTH = 200;
export const QUESTION_VERSION = /^studio_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function studioQuestions(value: unknown): StudioQuestion[] | null {
  if (!Array.isArray(value) || value.length > MAX_STUDIO_QUESTIONS) return null;
  const result: StudioQuestion[] = [];
  for (const q of value) {
    if (!q || typeof q !== "object" || Array.isArray(q) || Object.keys(q).length !== 4 ||
      typeof q.key !== "string" || !QUESTION_VERSION.test(q.key) ||
      typeof q.label !== "string" || !q.label.trim() || q.label.length > MAX_PROMPT_LENGTH ||
      /[\r\n\u2028\u2029]/.test(q.label) ||
      typeof q.required !== "boolean" || !["short_text", "long_text", "yes_no"].includes(q.type) ||
      result.some(item => item.key === q.key || item.label.toLowerCase() === q.label.trim().toLowerCase())
    ) return null;
    result.push({ key: q.key, label: q.label.trim(), type: q.type, required: q.required });
  }
  return result;
}

export function withStudioQuestions(steps: readonly Step[], questions: readonly StudioQuestion[]) {
  return steps.map(step => step.id === 2 ? { ...step, questions: [...step.questions, ...questions] } : step);
}

export function studioAnswerLimit(q: Question) {
  if (!q.key.startsWith("studio_")) return undefined;
  return q.type === "short_text" ? 250 : 2000;
}

export function studioAnswerError(answers: Record<string, unknown>, steps: readonly Step[]) {
  for (const step of steps) {
    for (const q of step.questions) {
      const limit = studioAnswerLimit(q);
      if (!limit || !Object.hasOwn(answers, q.key)) continue;
      const value = answers[q.key];
      if (typeof value !== "string" || value.length > limit || value.includes("\0")) {
        return "Please enter a valid response to the studio question (up to " + limit + " characters).";
      }
      if (q.type === "yes_no" && value !== "" && value !== "yes" && value !== "no") {
        return "Please choose Yes or No for the studio question.";
      }
    }
  }
  return null;
}
