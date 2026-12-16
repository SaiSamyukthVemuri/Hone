import { describe, expect, it } from "vitest";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { INTAKE_STEPS } from "@/lib/intake/questions";
import { STANDARD_SECTION_LOCKS, standardSectionLock } from "@/app/(app)/settings/forms/intake-preview/section-locks";
import { moveQuestion } from "@/app/(app)/settings/forms/intake-preview/move";

describe("locked standard intake sections", () => {
  it("gives every standard section of every questionnaire version a reason", () => {
    const issued = ISSUED_QUESTIONNAIRE.catalogue.steps.map(step => step.id);
    const legacy = INTAKE_STEPS.map(step => step.id);
    for (const id of new Set([...issued, ...legacy])) {
      expect(standardSectionLock(id), `step ${id}`).toBeTruthy();
    }
    expect(Object.keys(STANDARD_SECTION_LOCKS).map(Number).sort()).toEqual([...new Set(issued)].sort());
  });

  it("covers the safety screening the audit names", () => {
    const keysOf = (id: number) => ISSUED_QUESTIONNAIRE.catalogue.steps.find(s => s.id === id)!.questions.map(q => q.key);
    expect(keysOf(4)).toEqual(expect.arrayContaining(["scarring_tendency", "fitz_eye_color"]));
    expect(standardSectionLock(4)).toMatch(/Fitzpatrick/);
    expect(keysOf(3)).toEqual(expect.arrayContaining(["has_allergies", "medical_conditions"]));
    expect(standardSectionLock(3)).toMatch(/allergies/);
  });

  it("keeps each reason short, plain and free of raw keys", () => {
    for (const reason of Object.values(STANDARD_SECTION_LOCKS)) {
      expect(reason.length).toBeLessThanOrEqual(64);
      expect(reason).not.toMatch(/[—_]/);
    }
  });

  it("returns no lock for an owner-added question's step position beyond the catalogue", () => {
    expect(standardSectionLock(99)).toBeUndefined();
  });
});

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
