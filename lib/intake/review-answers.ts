import {
  isCanonicalYesNoAnswer,
  isQuestionVisible,
  type Step,
  type Question,
} from "@/lib/intake/questions";
import type { IntakeLifecycleStatus } from "@/lib/intake/acknowledgements";

export type ReviewAnswerState =
  | "answered"
  | "unrecognized"
  | "not_applicable"
  | "not_collected"
  | "unanswered";

export const REVIEW_ANSWER_COPY: Record<
  Exclude<ReviewAnswerState, "answered">,
  string
> = {
  unrecognized: "Unknown (unrecognized answer)",
  not_applicable: "Not applicable",
  not_collected: "Not collected on this intake",
  unanswered: "Not answered",
};

export function yesNoAnswerLabel(value: unknown): string {
  if (isCanonicalYesNoAnswer(value)) return value === "yes" ? "Yes" : "No";
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    return REVIEW_ANSWER_COPY.unanswered;
  }
  return REVIEW_ANSWER_COPY.unrecognized;
}

function hasStoredAnswer(q: Question, value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (q.type === "multi_select") {
    return Array.isArray(value) && value.length > 0;
  }
  if (typeof value === "string") return value.trim().length > 0;
  return true;
}

export function reviewAnswerState(
  q: Question,
  responses: Record<string, unknown>,
  status: IntakeLifecycleStatus,
  steps?: ReadonlyArray<Step>,
): ReviewAnswerState {
  if (!isQuestionVisible(q, responses, steps)) return "not_applicable";

  if (hasStoredAnswer(q, responses[q.key])) {
    if (q.type === "yes_no" && !isCanonicalYesNoAnswer(responses[q.key])) return "unrecognized";
    return "answered";
  }

  const terminal = status === "submitted" || status === "reviewed";
  if (terminal && q.required) return "not_collected";

  return "unanswered";
}
