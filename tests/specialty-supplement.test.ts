import { describe, expect, it } from "vitest";
import { compileSupplement, type SpecialtySupplement } from "../lib/intake/specialty-supplement";
import { ALL_QUESTION_KEYS, INTAKE_STEPS, visibleQuestionsForStep } from "../lib/intake/questions";

const first = { key: "prior", label: "Previous visits?", type: "yes_no", required: true } as const;
const details = {
  key: "details", label: "Details", type: "long_text", required: false,
  showIf: { key: "prior", answer: "yes" },
} as const;
const template: SpecialtySupplement = {
  specialty: "demo", revision: 1, title: "Extra history", fields: [first, details],
};

describe("specialty supplement previews", () => {
  it("uses existing visibility logic without changing standard questions", () => {
    const { step } = compileSupplement(template);
    const steps = [...INTAKE_STEPS, step];
    expect(INTAKE_STEPS.some(s => s.id === step.id)).toBe(false);
    expect(visibleQuestionsForStep(step.id, {}, steps)).toEqual([step.questions[0]]);
    expect(visibleQuestionsForStep(step.id, { [step.questions[0].key]: "yes" }, steps))
      .toEqual(step.questions);
    expect(step.questions.some(q => ALL_QUESTION_KEYS.includes(q.key))).toBe(false);
  });

  it("preserves the compiled wording and separates revisions", () => {
    const field: SpecialtySupplement["fields"][number] = { ...first };
    const original = compileSupplement({ ...template, fields: [field] });
    field.label = "Changed";
    expect(original.step.questions[0].label).toBe(first.label);
    const next = compileSupplement({ ...template, revision: 2 });
    expect(next.step.questions[0].key).not.toBe(original.step.questions[0].key);
  });

  it("rejects duplicate, circular, forward and cross-form references", () => {
    for (const fields of [[first, first], [details, first], [details],
      [{ ...first, showIf: details.showIf }], [{ ...first, type: "date" as const }, details]]) {
      expect(() => compileSupplement({ ...template, fields })).toThrow();
    }
  });

  it("rejects incomplete or unversioned templates", () => {
    for (const patch of [{ revision: 0 }, { title: " " }, { fields: [] }, { specialty: "bad.key" }]) {
      expect(() => compileSupplement({ ...template, ...patch })).toThrow();
    }
  });
});
