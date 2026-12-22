import type { ClientIntakeForm } from "@/lib/types/database";
import { questionnaireForRow, type Questionnaire } from "./questionnaire";
import { getQuestionByKey, type Question } from "./questions";
import { REVIEW_ANSWER_COPY, reviewAnswerState, yesNoAnswerLabel } from "./review-answers";
import { deriveIntakeReviewFlags, type IntakeReviewFlag } from "./review-flags";

export type ComparableIntake = Pick<
  ClientIntakeForm,
  "id" | "studio_id" | "client_id" | "status" | "submitted_at" | "reviewed_at" | "responses" | "questionnaire_snapshot"
>;

export type ComparedAnswer = { answered: boolean; text: string; notes: string | null };

export type AnswerChange = {
  key: string;
  label: string;
  previousLabel: string | null;
  before: ComparedAnswer;
  now: ComparedAnswer;
  added: string[];
  removed: string[];
  newFlags: IntakeReviewFlag[];
};

export type ChangeSection = { title: string; changes: AnswerChange[] };

export type IntakeComparison =
  | { state: "unavailable"; unverified: "current" | "earlier" }
  | {
      state: "compared";
      sections: ChangeSection[];
      changed: number;
      same: number;
      reworded: Array<{ key: string; before: string; now: string }>;
      wordingUnknown: boolean;
    };

const NOT_ASKED = "Not asked";
const HEALTH_FIRST: ReadonlyArray<string> = ["medical_conditions", "fitz_eye_color"];

export type EarlierIntake<T> = { intake: T; reviewedFirst: boolean; unreviewedBetween: T[] };

function wasReviewedBefore(row: ComparableIntake, intake: ComparableIntake): boolean {
  if (row.status !== "reviewed") return false;
  if (intake.status !== "reviewed" || !intake.reviewed_at || !row.reviewed_at) return true;
  return Date.parse(row.reviewed_at) <= Date.parse(intake.reviewed_at);
}

export function earlierIntakeToCompare<T extends ComparableIntake>(history: ReadonlyArray<T>, intake: T): EarlierIntake<T> | null {
  if (intake.status === "in_progress" || !intake.submitted_at) return null;
  const submittedAt = Date.parse(intake.submitted_at);
  const newestFirst = history
    .filter((row) =>
      // Security: only this client's own intakes in this studio are ever compared.
      row.studio_id === intake.studio_id && row.client_id === intake.client_id &&
      row.id !== intake.id && row.status !== "in_progress" && !!row.submitted_at && Date.parse(row.submitted_at) < submittedAt)
    .sort((a, b) => Date.parse(b.submitted_at!) - Date.parse(a.submitted_at!));
  if (newestFirst.length === 0) return null;
  // Constraint: changes in an intake nobody reviewed must still show, so compare with the last reviewed one.
  const reviewed = newestFirst.findIndex((row) => wasReviewedBefore(row, intake));
  if (reviewed < 0) return { intake: newestFirst[0], reviewedFirst: false, unreviewedBetween: [] };
  return { intake: newestFirst[reviewed], reviewedFirst: true, unreviewedBetween: newestFirst.slice(0, reviewed) };
}

type Side = { questionnaire: Questionnaire; responses: Record<string, unknown>; status: ComparableIntake["status"] };
type ReadAnswer = ComparedAnswer & { compareBy: string; selected: Map<string, string> };

function sideOf(intake: ComparableIntake): Side {
  return {
    questionnaire: questionnaireForRow(intake.questionnaire_snapshot),
    responses: (intake.responses ?? {}) as Record<string, unknown>,
    status: intake.status,
  };
}

function cleanText(value: string): string {
  return value.replace(/\r\n?/g, "\n").trim();
}

function readAnswer(q: Question | undefined, side: Side): ReadAnswer {
  const none = (text: string): ReadAnswer => ({ answered: false, text, notes: null, compareBy: "", selected: new Map() });
  if (!q) return none(NOT_ASKED);
  const state = reviewAnswerState(q, side.responses, side.status, side.questionnaire.steps);
  if (state !== "answered" && state !== "unrecognized") return none(REVIEW_ANSWER_COPY[state]);

  const value = side.responses[q.key];
  const labelOf = (v: string) => q.options?.find((o) => o.value === v)?.label ?? v;
  const answer = (text: string, compareBy: unknown, notes: string | null = null, selected = new Map<string, string>()): ReadAnswer => ({
    answered: true, text, notes, compareBy: JSON.stringify([compareBy, notes]), selected,
  });

  if (q.type === "multi_select" && Array.isArray(value)) {
    const selected = new Map(value.filter((v): v is string => typeof v === "string").map((v) => [v, labelOf(v)]));
    return answer([...selected.values()].join(", "), [...selected.keys()].sort(), null, selected);
  }
  if (q.type === "yes_no") {
    const rawNotes = side.responses[`${q.key}_notes`];
    const notes = typeof rawNotes === "string" && rawNotes.trim() ? cleanText(rawNotes) : null;
    return answer(yesNoAnswerLabel(value), value, notes);
  }
  if (q.type === "checkbox") return answer(value === true ? "Confirmed" : "Not confirmed", value === true);
  if (typeof value === "string") {
    return answer(q.type === "single_select" ? labelOf(value) : cleanText(value), cleanText(value));
  }
  return answer(JSON.stringify(value), value);
}

const missingFrom = (from: Map<string, string>, other: Map<string, string>) =>
  [...from].filter(([value]) => !other.has(value)).map(([, label]) => label);

export function compareIntakes(previous: ComparableIntake, current: ComparableIntake): IntakeComparison {
  const was = sideOf(previous);
  const is = sideOf(current);
  if (is.questionnaire.kind === "invalid") return { state: "unavailable", unverified: "current" };
  if (was.questionnaire.kind === "invalid") return { state: "unavailable", unverified: "earlier" };

  const wordingUnknown = was.questionnaire.kind === "legacy" || is.questionnaire.kind === "legacy";
  const flagsBefore = new Set(deriveIntakeReviewFlags(was.responses, was.questionnaire.steps).map((f) => f.id));
  const flagsRaised = deriveIntakeReviewFlags(is.responses, is.questionnaire.steps).filter((f) => !flagsBefore.has(f.id));

  const reworded: Array<{ key: string; before: string; now: string }> = [];
  const groups = is.questionnaire.steps.map((step) => ({ title: step.title, keys: step.questions.map((q) => q.key) }));
  for (const step of was.questionnaire.steps) {
    const dropped = step.questions.filter((q) => !getQuestionByKey(q.key, is.questionnaire.steps)).map((q) => q.key);
    if (dropped.length === 0) continue;
    const group = groups.find((g) => g.title === step.title);
    if (group) group.keys.push(...dropped);
    else groups.push({ title: step.title, keys: dropped });
  }

  let same = 0;
  let changed = 0;
  const sections: Array<ChangeSection & { rank: number }> = [];
  for (const group of groups) {
    const changes: AnswerChange[] = [];
    for (const key of group.keys) {
      const oldQuestion = getQuestionByKey(key, was.questionnaire.steps);
      const newQuestion = getQuestionByKey(key, is.questionnaire.steps);
      const before = readAnswer(oldQuestion, was);
      const now = readAnswer(newQuestion, is);
      if (!before.answered && !now.answered) continue;
      const label = (newQuestion ?? oldQuestion)!.label;
      const wordingChanged = !wordingUnknown && !!oldQuestion && !!newQuestion && oldQuestion.label !== newQuestion.label;
      if (before.compareBy === now.compareBy) {
        same += 1;
        if (wordingChanged) reworded.push({ key, before: oldQuestion.label, now: newQuestion.label });
        continue;
      }
      const partial = [...now.selected.keys()].some((value) => before.selected.has(value));
      changes.push({
        key,
        label,
        previousLabel: wordingChanged ? oldQuestion.label : null,
        before: { answered: before.answered, text: before.text, notes: before.notes },
        now: { answered: now.answered, text: now.text, notes: now.notes },
        added: partial ? missingFrom(now.selected, before.selected) : [],
        removed: partial ? missingFrom(before.selected, now.selected) : [],
        newFlags: now.answered ? flagsRaised.filter((f) => f.id.startsWith(`${key}:`)) : [],
      });
    }
    if (changes.length === 0) continue;
    changed += changes.length;
    const rank = HEALTH_FIRST.findIndex((key) => group.keys.includes(key));
    sections.push({
      title: group.title,
      rank: rank < 0 ? HEALTH_FIRST.length : rank,
      changes: changes.sort((a, b) => Number(b.newFlags.length > 0) - Number(a.newFlags.length > 0)),
    });
  }
  sections.sort((a, b) => a.rank - b.rank);
  return {
    state: "compared",
    sections: sections.map(({ title, changes }) => ({ title, changes })),
    changed,
    same,
    reworded,
    wordingUnknown,
  };
}

export function changeSummary(comparison: IntakeComparison, earlier: EarlierIntake<ComparableIntake>): string {
  if (comparison.state === "unavailable" && comparison.unverified === "current") {
    return "Hone cannot verify the questionnaire saved with this intake, so it cannot be compared with an earlier one.";
  }
  const skipped = earlier.unreviewedBetween.length;
  const between = skipped === 0 ? "" : ` ${skipped} ${skipped === 1 ? "intake in between was" : "intakes in between were"} not reviewed first.`;
  const against = earlier.reviewedFirst ? "the intake reviewed before this one" : "the previous intake";
  if (comparison.state === "unavailable") return `Hone could not compare this intake with ${against}. Read every answer.${between}`;
  const count = comparison.changed === 0 ? "No answers" : `${comparison.changed} ${comparison.changed === 1 ? "answer" : "answers"}`;
  return earlier.reviewedFirst
    ? `${count} changed since ${against}.${between}`
    : `${count} changed since ${against}, but that intake was not reviewed first. Read every answer.`;
}
