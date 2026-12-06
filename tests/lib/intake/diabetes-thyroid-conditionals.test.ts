import { describe, expect, it } from "vitest";
import {
  ALL_QUESTION_KEYS,
  CLIENT_OWNED_RESPONSE_KEYS,
  INTAKE_STEPS,
  PRACTITIONER_ENTERABLE_STEPS,
  findInvalidChoiceAnswers,
  findMissingRequiredAnswers,
  getQuestionByKey,
  getOptionLabel,
  isConditionalSatisfied,
  visibleQuestionsForStep,
  type Question,
} from "@/lib/intake/questions";
import {
  REVIEW_ANSWER_COPY,
  reviewAnswerState,
  type ReviewAnswerState,
} from "@/lib/intake/review-answers";

function reviewerSees(state: ReviewAnswerState): string {
  return state === "answered" ? "<the stored answer>" : REVIEW_ANSWER_COPY[state];
}

const MEDICAL_STEP_ID = 3;

function q(key: string): Question {
  const found = getQuestionByKey(key);
  expect(found, `question ${key} not found`).toBeDefined();
  return found!;
}

function withConditions(...values: string[]): Record<string, unknown> {
  return { medical_conditions: values };
}

describe("1. the question definitions", () => {
  it("adds exactly two questions, both on the Medical step", () => {
    const step = INTAKE_STEPS.find((s) => s.id === MEDICAL_STEP_ID);
    expect(step).toBeDefined();
    const keys = step!.questions.map((qq) => qq.key);
    expect(keys).toContain("diabetes_type");
    expect(keys).toContain("thyroid_type");
  });

  it("places each child immediately after the parent it depends on", () => {
    const step = INTAKE_STEPS.find((s) => s.id === MEDICAL_STEP_ID)!;
    const keys = step.questions.map((qq) => qq.key);
    expect(keys.indexOf("diabetes_type")).toBe(
      keys.indexOf("medical_conditions") + 1,
    );
    expect(keys.indexOf("thyroid_type")).toBe(
      keys.indexOf("diabetes_type") + 1,
    );
  });

  it("uses single-choice controls with the exact canonical values", () => {
    expect(q("diabetes_type").type).toBe("single_select");
    expect(q("diabetes_type").options?.map((o) => o.value)).toEqual([
      "type_1",
      "type_2",
      "gestational",
      "other_or_unsure",
    ]);
    expect(q("diabetes_type").options?.map((o) => o.label)).toEqual([
      "Type 1",
      "Type 2",
      "Gestational diabetes",
      "Other / not sure",
    ]);

    expect(q("thyroid_type").type).toBe("single_select");
    expect(q("thyroid_type").options?.map((o) => o.value)).toEqual([
      "hypothyroidism",
      "hyperthyroidism",
      "other_or_unsure",
    ]);
    expect(q("thyroid_type").options?.map((o) => o.label)).toEqual([
      "Hypothyroidism",
      "Hyperthyroidism",
      "Other / not sure",
    ]);
  });

  it("gives every set a truthful catch-all, because the field is required", () => {
    for (const key of ["diabetes_type", "thyroid_type"]) {
      const values = q(key).options?.map((o) => o.value) ?? [];
      expect(values, key).toContain("other_or_unsure");
      expect(q(key).required, key).toBe(true);
    }
    expect(q("diabetes_type").options?.map((o) => o.value)).toContain(
      "gestational",
    );
  });

  it("is required, and conditional on its own parent option only", () => {
    expect(q("diabetes_type").required).toBe(true);
    expect(q("diabetes_type").conditional).toEqual({
      whenKey: "medical_conditions",
      whenEquals: ["diabetes"],
    });

    expect(q("thyroid_type").required).toBe(true);
    expect(q("thyroid_type").conditional).toEqual({
      whenKey: "medical_conditions",
      whenEquals: ["thyroid"],
    });
  });

  it("carries self-contained labels, because review renders them alone", () => {
    for (const key of ["diabetes_type", "thyroid_type"]) {
      const label = q(key).label;
      expect(label.length).toBeGreaterThan(10);
      expect(label.toLowerCase()).toMatch(/diabetes|thyroid/);
    }
  });

  it("leaves the parent question and its options untouched", () => {
    const parent = q("medical_conditions");
    expect(parent.type).toBe("multi_select");
    const values = parent.options?.map((o) => o.value) ?? [];
    expect(values).toContain("diabetes");
    expect(values).toContain("thyroid");
    expect(getOptionLabel("medical_conditions", "diabetes")).toBe("Diabetes");
    expect(getOptionLabel("medical_conditions", "thyroid")).toBe(
      "Thyroid disorder (hyper or hypothyroid)",
    );
  });

  it("adds no free-text escape hatch", () => {
    for (const key of ["diabetes_type", "thyroid_type"]) {
      expect(q(key).followUpNotesPrompt).toBeUndefined();
    }
  });
});

describe("2. visibility follows the affirmative parent answer", () => {
  it("hides both children when neither condition is selected", () => {
    const visible = visibleQuestionsForStep(
      MEDICAL_STEP_ID,
      withConditions("pcos"),
    ).map((qq) => qq.key);
    expect(visible).not.toContain("diabetes_type");
    expect(visible).not.toContain("thyroid_type");
  });

  it("shows the diabetes child — and ONLY it — when diabetes is selected", () => {
    const visible = visibleQuestionsForStep(
      MEDICAL_STEP_ID,
      withConditions("diabetes"),
    ).map((qq) => qq.key);
    expect(visible).toContain("diabetes_type");
    expect(visible).not.toContain("thyroid_type");
  });

  it("shows the thyroid child — and ONLY it — when thyroid is selected", () => {
    const visible = visibleQuestionsForStep(
      MEDICAL_STEP_ID,
      withConditions("thyroid"),
    ).map((qq) => qq.key);
    expect(visible).toContain("thyroid_type");
    expect(visible).not.toContain("diabetes_type");
  });

  it("shows both when both are selected, alongside other conditions", () => {
    const visible = visibleQuestionsForStep(
      MEDICAL_STEP_ID,
      withConditions("pregnancy", "diabetes", "thyroid", "pcos"),
    ).map((qq) => qq.key);
    expect(visible).toContain("diabetes_type");
    expect(visible).toContain("thyroid_type");
  });

  it("hides both for an intake that never answered the parent at all", () => {
    for (const key of ["diabetes_type", "thyroid_type"]) {
      expect(isConditionalSatisfied({}, q(key).conditional)).toBe(false);
    }
  });
});

describe("3. required-ness is conditional, server-side", () => {
  it("does not demand a type when the condition is not reported", () => {
    const missing = findMissingRequiredAnswers(withConditions("pcos"));
    expect(missing).not.toContain("diabetes_type");
    expect(missing).not.toContain("thyroid_type");
  });

  it("demands the diabetes type once diabetes is reported", () => {
    const missing = findMissingRequiredAnswers(withConditions("diabetes"));
    expect(missing).toContain("diabetes_type");
    expect(missing).not.toContain("thyroid_type");
  });

  it("demands the thyroid type once a thyroid condition is reported", () => {
    const missing = findMissingRequiredAnswers(withConditions("thyroid"));
    expect(missing).toContain("thyroid_type");
    expect(missing).not.toContain("diabetes_type");
  });

  it("is satisfied by EVERY canonical value, catch-alls included", () => {
    for (const opt of q("diabetes_type").options ?? []) {
      const missing = findMissingRequiredAnswers({
        ...withConditions("diabetes"),
        diabetes_type: opt.value,
      });
      expect(missing, `diabetes_type=${opt.value}`).not.toContain(
        "diabetes_type",
      );
    }
    for (const opt of q("thyroid_type").options ?? []) {
      const missing = findMissingRequiredAnswers({
        ...withConditions("thyroid"),
        thyroid_type: opt.value,
      });
      expect(missing, `thyroid_type=${opt.value}`).not.toContain("thyroid_type");
    }
  });

  it("stops demanding the type as soon as the parent is deselected", () => {
    const missing = findMissingRequiredAnswers({
      medical_conditions: ["pcos"],
      diabetes_type: "type_1",
    });
    expect(missing).not.toContain("diabetes_type");
  });
});

describe("4. only the offered values are accepted", () => {
  it("accepts every canonical value, on both questions", () => {
    for (const opt of q("diabetes_type").options ?? []) {
      expect(
        findInvalidChoiceAnswers({
          ...withConditions("diabetes"),
          diabetes_type: opt.value,
        }),
        `diabetes_type=${opt.value}`,
      ).toEqual([]);
    }
    for (const opt of q("thyroid_type").options ?? []) {
      expect(
        findInvalidChoiceAnswers({
          ...withConditions("thyroid"),
          thyroid_type: opt.value,
        }),
        `thyroid_type=${opt.value}`,
      ).toEqual([]);
    }
  });

  it("keeps the two questions' option sets separate", () => {
    expect(
      findInvalidChoiceAnswers({
        ...withConditions("thyroid"),
        thyroid_type: "gestational",
      }),
    ).toContain("thyroid_type");
    expect(
      findInvalidChoiceAnswers({
        ...withConditions("diabetes"),
        diabetes_type: "hypothyroidism",
      }),
    ).toContain("diabetes_type");
    expect(
      findInvalidChoiceAnswers({
        ...withConditions("diabetes", "thyroid"),
        diabetes_type: "other_or_unsure",
        thyroid_type: "other_or_unsure",
      }),
    ).toEqual([]);
  });

  it("rejects free text, near-misses and wrong-question values", () => {
    for (const bad of [
      "Type 1", // the LABEL, not the value
      "type_3",
      "type_1 ", // trailing space
      "gestational_diabetes", // near-miss on a real value
      "other", // near-miss on the catch-all
      "unsure",
      "hypothyroidism", // right value, wrong question
      "",
      " ",
    ]) {
      const invalid = findInvalidChoiceAnswers({
        ...withConditions("diabetes"),
        diabetes_type: bad,
      });
      if (bad.trim() === "") {
        expect(invalid, `blank ${JSON.stringify(bad)}`).not.toContain(
          "diabetes_type",
        );
      } else {
        expect(invalid, `value ${JSON.stringify(bad)}`).toContain(
          "diabetes_type",
        );
      }
    }
  });

  it("rejects non-string values", () => {
    for (const bad of [1, true, null, ["type_1"], { value: "type_1" }]) {
      const invalid = findInvalidChoiceAnswers({
        ...withConditions("diabetes"),
        diabetes_type: bad,
      });
      if (bad === null) {
        expect(invalid).not.toContain("diabetes_type");
      } else {
        expect(invalid, `value ${JSON.stringify(bad)}`).toContain(
          "diabetes_type",
        );
      }
    }
  });

  it("ignores a value whose question does not apply", () => {
    expect(
      findInvalidChoiceAnswers({
        medical_conditions: ["pcos"],
        diabetes_type: "nonsense",
      }),
    ).toEqual([]);
  });

  it("leaves a complete, legitimate intake alone", () => {
    const complete: Record<string, unknown> = {};
    for (const step of INTAKE_STEPS) {
      for (const qq of step.questions) {
        if (qq.type === "single_select") {
          complete[qq.key] = qq.options?.[0]?.value;
        }
      }
    }
    expect(findInvalidChoiceAnswers(complete)).toEqual([]);
  });
});

describe("5. the practitioner review tells the truth about what is known", () => {
  const answered = {
    ...withConditions("diabetes"),
    diabetes_type: "type_1",
  };

  it("renders a recorded type as the answer", () => {
    expect(reviewAnswerState(q("diabetes_type"), answered, "reviewed")).toBe(
      "answered",
    );
    expect(getOptionLabel("diabetes_type", "type_1")).toBe("Type 1");
  });

  it("renders EVERY canonical value as a real answer with its own label", () => {
    for (const key of ["diabetes_type", "thyroid_type"] as const) {
      const condition = key === "diabetes_type" ? "diabetes" : "thyroid";
      for (const opt of q(key).options ?? []) {
        const responses = { ...withConditions(condition), [key]: opt.value };
        expect(
          reviewAnswerState(q(key), responses, "reviewed"),
          `${key}=${opt.value}`,
        ).toBe("answered");
        expect(getOptionLabel(key, opt.value)).toBe(opt.label);
        expect(getOptionLabel(key, opt.value)).not.toBe(opt.value);
      }
    }
  });

  it("distinguishes 'not sure' from 'never asked' and 'never collected'", () => {
    const unsure = {
      ...withConditions("diabetes"),
      diabetes_type: "other_or_unsure",
    };
    expect(reviewAnswerState(q("diabetes_type"), unsure, "reviewed")).toBe(
      "answered",
    );
    expect(getOptionLabel("diabetes_type", "other_or_unsure")).toBe(
      "Other / not sure",
    );

    expect(
      reviewAnswerState(q("diabetes_type"), withConditions("diabetes"), "reviewed"),
    ).toBe("not_collected");
    expect(
      reviewAnswerState(q("diabetes_type"), withConditions("pcos"), "reviewed"),
    ).toBe("not_applicable");

    const seen = new Set([
      reviewerSees("answered"),
      reviewerSees("not_collected"),
      reviewerSees("not_applicable"),
    ]);
    expect(seen.size).toBe(3);
  });

  it("marks the child not applicable when the client did not report it", () => {
    const state = reviewAnswerState(
      q("diabetes_type"),
      withConditions("pcos"),
      "reviewed",
    );
    expect(state).toBe("not_applicable");
    expect(reviewerSees(state)).toBe("Not applicable");
  });

  it("does NOT present a stale type as the client's answer", () => {
    const stale = {
      medical_conditions: ["pcos"],
      diabetes_type: "type_1",
    };
    expect(reviewAnswerState(q("diabetes_type"), stale, "reviewed")).toBe(
      "not_applicable",
    );
    expect(reviewAnswerState(q("diabetes_type"), stale, "submitted")).toBe(
      "not_applicable",
    );
  });

  it("says 'never collected' — not 'not answered' — for a historical intake", () => {
    const legacy = withConditions("diabetes");
    for (const status of ["submitted", "reviewed"] as const) {
      const state = reviewAnswerState(q("diabetes_type"), legacy, status);
      expect(state, status).toBe("not_collected");
      expect(reviewerSees(state)).toBe("Not collected on this intake");
    }
  });

  it("never names a type for a historical intake", () => {
    const legacy = withConditions("diabetes", "thyroid");
    for (const key of ["diabetes_type", "thyroid_type"]) {
      const state = reviewAnswerState(q(key), legacy, "reviewed");
      const copy = reviewerSees(state);
      for (const invented of [
        "Type 1",
        "Type 2",
        "Hypothyroidism",
        "Hyperthyroidism",
      ]) {
        expect(copy, `${key} must not imply ${invented}`).not.toContain(
          invented,
        );
      }
    }
  });

  it("says 'not answered' while the client can still answer", () => {
    const state = reviewAnswerState(
      q("diabetes_type"),
      withConditions("diabetes"),
      "in_progress",
    );
    expect(state).toBe("unanswered");
    expect(reviewerSees(state)).toBe("Not answered");
  });

  it("keeps an optional unanswered question out of 'never collected'", () => {
    const optional = q("outcome_hoped");
    expect(optional.required).toBeFalsy();
    expect(reviewAnswerState(optional, {}, "reviewed")).toBe("unanswered");
  });

  it("still renders a false checkbox as an answer, not as missing", () => {
    const ack = q("ack_accurate");
    expect(reviewAnswerState(ack, { ack_accurate: false }, "reviewed")).toBe(
      "answered",
    );
  });

  it("mutates nothing it reads", () => {
    const before = {
      ...withConditions("diabetes"),
      diabetes_type: "type_1",
    };
    const snapshot = JSON.parse(JSON.stringify(before));
    for (const step of INTAKE_STEPS) {
      for (const qq of step.questions) {
        reviewAnswerState(qq, before, "reviewed");
      }
    }
    expect(before).toEqual(snapshot);
  });
});

describe("6. the practitioner-assisted path reaches these answers", () => {
  it("keeps the Medical step practitioner-enterable", () => {
    expect(PRACTITIONER_ENTERABLE_STEPS.map((s) => s.id)).toContain(
      MEDICAL_STEP_ID,
    );
  });

  it("does NOT make the new answers client-owned", () => {
    for (const key of [
      "diabetes_type",
      "thyroid_type",
      "diabetes_type_notes",
      "thyroid_type_notes",
    ]) {
      expect(CLIENT_OWNED_RESPONSE_KEYS.has(key), key).toBe(false);
    }
  });

  it("keeps the client-owned boundary exactly where it was", () => {
    for (const key of ["ack_accurate", "ack_will_update"]) {
      expect(CLIENT_OWNED_RESPONSE_KEYS.has(key), key).toBe(true);
    }
  });

  it("admits the new keys through the response whitelist", () => {
    for (const key of ["diabetes_type", "thyroid_type"]) {
      expect(ALL_QUESTION_KEYS).toContain(key);
      expect(ALL_QUESTION_KEYS).toContain(`${key}_notes`);
    }
  });
});
