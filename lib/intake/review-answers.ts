import {
  isCanonicalYesNoAnswer,
  isQuestionVisible,
  type Step,
  type Question,
} from "@/lib/intake/questions";
import type { IntakeLifecycleStatus } from "@/lib/intake/acknowledgements";

export type ReviewAnswerState =
  | "answered"
  // Historic malformed values are not a clinical negative and are never rewritten.
  | "unrecognized"
  // The question's parent condition is not satisfied by this record, so the
  // client was never shown it. Any value still stored under this key is stale
  // and is NOT the client's answer: callers must not render it.
  | "not_applicable"
  // Applicable and required, but absent from a terminal record: this intake
  // predates the question. Never collected: do not imply the client declined.
  | "not_collected"
  // Applicable and absent, and the record can still change (or the question is
  // optional and was skipped).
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
