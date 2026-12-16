import { describe, expect, it } from "vitest";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { moveQuestion } from "@/app/(app)/settings/forms/intake-preview/move";

describe("reordering studio questions", () => {
  const list = ["a", "b", "c"];

  it("moves a question up or down by one place", () => {
    expect(moveQuestion(list, 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveQuestion(list, 1, 1)).toEqual(["a", "c", "b"]);
    expect(list).toEqual(["a", "b", "c"]);
  });

  it("leaves the list unchanged at either end", () => {
    expect(moveQuestion(list, 0, -1)).toEqual(list);
    expect(moveQuestion(list, 2, 1)).toEqual(list);
  });
});

describe("versioning across owner edits", () => {
  const key = (n: number) => `studio_00000000-0000-4000-8000-00000000000${n}`;
  const pinned = (revision: string, questions: unknown[]) => ({
    schema_version: 2,
    base_version: ISSUED_QUESTIONNAIRE.catalogue_version,
    catalogue_version: `studio_${revision}`,
    studio_questions: questions,
  });
  const first = { key: key(1), label: "Any events coming up?", type: "short_text", required: false };
  const second = { key: key(2), label: "Preferred appointment time?", type: "short_text", required: true };

  it("renders an old intake with the wording and order it was issued with", () => {
    const issuedEarlier = pinned("11111111-1111-4111-8111-111111111111", [first, second]);
    const issuedLater = pinned("22222222-2222-4222-8222-222222222222", [
      { ...second, required: false }, { ...first, label: "Any weddings or events coming up?" },
    ]);
    const studioQuestionsOf = (row: unknown) => questionnaireForRow(row).steps[1].questions.filter(q => q.key.startsWith("studio_"));
    expect(studioQuestionsOf(issuedEarlier)).toEqual([first, second]);
    expect(studioQuestionsOf(issuedLater).map(q => q.label)).toEqual(["Preferred appointment time?", "Any weddings or events coming up?"]);
  });
});
