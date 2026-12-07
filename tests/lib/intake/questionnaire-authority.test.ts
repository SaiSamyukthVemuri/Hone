import { describe, expect, it, vi } from "vitest";
import {
  ACKNOWLEDGEMENTS_STEP_ID,
  ANSWER_ERROR_COPY,
  INTAKE_STEPS,
  PRACTITIONER_ENTERABLE_STEPS,
  TOTAL_STEPS,
  isAnswerProvided,
  findInvalidChoiceAnswers,
  findMissingRequiredAnswers,
  isConditionalSatisfied,
  isValidIntakeDate,
  isValidIntakeEmail,
  stepById,
  validateVisibleAnswers,
  visibleQuestionsForStep,
  type Question,
} from "@/lib/intake/questions";
import { reviewAnswerState, REVIEW_ANSWER_COPY, yesNoAnswerLabel } from "@/lib/intake/review-answers";

describe("CLN-004 canonical yes/no answers", () => {
  const question = INTAKE_STEPS.flatMap((s) => s.questions).find((q) => q.key === "has_allergies")!;

  it.each(["maybe", "YES", "No", " yes ", true, false, 1, {}, ["no"]])(
    "refuses noncanonical answer %j instead of treating it as a negative",
    (value) => {
      expect(findInvalidChoiceAnswers({ has_allergies: value })).toContain("has_allergies");
      expect(reviewAnswerState(question, { has_allergies: value }, "submitted")).toBe("unrecognized");
      expect(yesNoAnswerLabel(value)).toBe("Unknown (unrecognized answer)");
    },
  );

  it.each(["yes", "no"])("accepts canonical %s without relabelling history", (value) => {
    expect(findInvalidChoiceAnswers({ has_allergies: value })).not.toContain("has_allergies");
    expect(reviewAnswerState(question, { has_allergies: value }, "submitted")).toBe("answered");
    expect(yesNoAnswerLabel(value)).toBe(value === "yes" ? "Yes" : "No");
  });

  it("keeps incomplete drafts and missing historic answers distinct from invalid answers", () => {
    for (const value of [undefined, null, "", "  "]) {
      expect(findInvalidChoiceAnswers({ has_allergies: value })).not.toContain("has_allergies");
    }
    expect(reviewAnswerState(question, {}, "in_progress")).toBe("unanswered");
    expect(reviewAnswerState(question, {}, "submitted")).toBe("not_collected");
    expect(REVIEW_ANSWER_COPY).toHaveProperty("unrecognized", "Unknown (unrecognized answer)");
    expect(yesNoAnswerLabel(undefined)).toBe("Not answered");
    const conditional = INTAKE_STEPS.flatMap((s) => s.questions).find((q) => q.key === "requires_epipen")!;
    expect(reviewAnswerState(conditional, { has_allergies: "no", requires_epipen: "maybe" }, "reviewed")).toBe("not_applicable");
  });
});

// PARITY GUARD for the shared questionnaire authority.
//
// The conditional-visibility predicate and the per-step required / email /
// date-of-birth rules used to live privately inside
// app/intake/[token]/IntakeWizard.tsx. They were lifted into
// lib/intake/questions.ts so the practitioner-assisted editor evaluates the
// questionnaire with the SAME code rather than a lookalike.
//
// The functions below are the ORIGINAL wizard implementations, transcribed
// verbatim from production commit 88d9949 (PR #518 merge). They are the
// reference oracle: every assertion in this file compares the shared exports
// against them over the real INTAKE_STEPS catalogue and a broad set of
// response maps. If anyone edits the shared predicate — or reintroduces a
// private fork that drifts — these go red.

// --- ORIGINAL: IntakeWizard.tsx isVisible (88d9949, lines 250-259) ----------
const EMAIL_RE_ORIGINAL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isVisibleOriginal(
  q: Question,
  responses: Record<string, unknown>,
): boolean {
  if (!q.conditional) return true;
  const parent = responses[q.conditional.whenKey];
  const allowed = q.conditional.whenEquals;
  if (typeof parent === "string") return allowed.includes(parent);
  if (Array.isArray(parent)) {
    return parent.some((v) => typeof v === "string" && allowed.includes(v));
  }
  return false;
}

// --- ORIGINAL: IntakeWizard.tsx validateStep (88d9949, lines 101-134) -------
function validateStepOriginal(
  visibleQuestions: ReadonlyArray<Question>,
  responses: Record<string, unknown>,
  nowMs: number,
): Record<string, string> {
  const stepErrors: Record<string, string> = {};
  for (const q of visibleQuestions) {
    if (!q.required) continue;
    const v = responses[q.key];
    if (q.type === "multi_select") {
      if (!Array.isArray(v) || v.length === 0) {
        stepErrors[q.key] = "Please answer this question to continue.";
      }
      continue;
    }
    if (q.type === "checkbox") {
      if (v !== true) {
        stepErrors[q.key] = "Please confirm to continue.";
      }
      continue;
    }
    if (typeof v !== "string" || v.trim() === "") {
      stepErrors[q.key] = "Please answer this question to continue.";
      continue;
    }
    if (q.key === "email" && !EMAIL_RE_ORIGINAL.test(v.trim())) {
      stepErrors[q.key] = "Enter a valid email address.";
    }
    if (q.type === "date") {
      const d = new Date(v);
      const year = d.getUTCFullYear();
      if (Number.isNaN(d.getTime()) || year < 1900 || d.getTime() > nowMs) {
        stepErrors[q.key] = "Enter a valid date of birth.";
      }
    }
  }
  return stepErrors;
}

// ---------------------------------------------------------------------------
// A deterministic spread of response maps that actually exercises the
// conditionals: every conditional parent is driven to each of its trigger
// values, to a non-trigger value, to an array form, and to absent/wrong types.
// ---------------------------------------------------------------------------
const ALL_QUESTIONS: Question[] = INTAKE_STEPS.flatMap((s) => [...s.questions]);
const CONDITIONALS = ALL_QUESTIONS.filter((q) => q.conditional);

function responseMaps(): Array<Record<string, unknown>> {
  const maps: Array<Record<string, unknown>> = [
    {},
    { legal_name: "", email: "", date_of_birth: "" },
    { legal_name: "Dana", email: "dana@example.com", date_of_birth: "1990-04-02" },
    { email: "not-an-email", date_of_birth: "not-a-date" },
    { email: "a@b.c", date_of_birth: "1899-12-31" },
    { email: "  spaced@example.com  ", date_of_birth: "3000-01-01" },
  ];
  for (const q of CONDITIONALS) {
    const parentKey = q.conditional!.whenKey;
    for (const trigger of q.conditional!.whenEquals) {
      maps.push({ [parentKey]: trigger });
      maps.push({ [parentKey]: [trigger] });
      maps.push({ [parentKey]: [trigger, "__other__"] });
    }
    maps.push({ [parentKey]: "definitely-not-a-trigger" });
    maps.push({ [parentKey]: [] });
    maps.push({ [parentKey]: null });
    maps.push({ [parentKey]: 42 });
    maps.push({ [parentKey]: true });
    maps.push({ [parentKey]: { nested: "object" } });
  }
  // A fully answered map so the "no errors" path is exercised too.
  const complete: Record<string, unknown> = {};
  for (const q of ALL_QUESTIONS) {
    if (q.type === "multi_select") complete[q.key] = [q.options?.[0]?.value ?? "x"];
    else if (q.type === "checkbox") complete[q.key] = true;
    else if (q.type === "date") complete[q.key] = "1990-04-02";
    else if (q.key === "email") complete[q.key] = "dana@example.com";
    else if (q.type === "yes_no") complete[q.key] = "no";
    else if (q.type === "single_select") complete[q.key] = q.options?.[0]?.value ?? "x";
    else complete[q.key] = "answer";
  }
  maps.push(complete);
  return maps;
}

const MAPS = responseMaps();
const NOW = Date.parse("2026-08-07T12:00:00.000Z");

// ---------------------------------------------------------------------------
describe("conditional visibility matches the original wizard predicate", () => {
  it("covers a meaningful number of cases (guards against a vacuous sweep)", () => {
    expect(CONDITIONALS.length).toBeGreaterThanOrEqual(10);
    expect(MAPS.length).toBeGreaterThanOrEqual(50);
  });

  it("agrees for every question against every response map", () => {
    let compared = 0;
    let visibleTrue = 0;
    let visibleFalse = 0;
    for (const map of MAPS) {
      for (const q of ALL_QUESTIONS) {
        const shared = isConditionalSatisfied(map, q.conditional);
        const original = isVisibleOriginal(q, map);
        expect(
          shared,
          `visibility drift for ${q.key} with ${JSON.stringify(map).slice(0, 120)}`,
        ).toBe(original);
        compared += 1;
        if (original) visibleTrue += 1;
        else visibleFalse += 1;
      }
    }
    expect(compared).toBeGreaterThan(1000);
    // Both outcomes must actually occur, or the comparison proves nothing.
    expect(visibleTrue).toBeGreaterThan(0);
    expect(visibleFalse).toBeGreaterThan(0);
  });

  it("applies the original condition to every ancestor in the issued catalogue", () => {
    for (const map of MAPS) {
      for (const step of INTAKE_STEPS) {
        const shared = visibleQuestionsForStep(step.id, map).map((q) => q.key);
        function ancestorsMatch(q: Question): boolean {
          const condition = q.conditional;
          if (!condition) return true;
          const parent = ALL_QUESTIONS.find((candidate) => candidate.key === condition.whenKey);
          return !!parent && isVisibleOriginal(q, map) && ancestorsMatch(parent);
        }
        const original = step.questions
          .filter(ancestorsMatch)
          .map((q) => q.key);
        expect(shared).toEqual(original);
      }
    }
  });

  it("hides the metal description after the client changes metal allergy to No", () => {
    const question = ALL_QUESTIONS.find((q) => q.key === "metal_allergy_other_text")!;
    const responses = { metal_allergy: "no", metal_allergy_types: ["other"] };
    const answered = { ...responses, [question.key]: "Synthetic detail" };
    expect.soft(visibleQuestionsForStep(3, responses)).not.toContainEqual(question);
    expect.soft(findMissingRequiredAnswers(responses)).not.toContain(question.key);
    expect.soft(reviewAnswerState(question, answered, "submitted")).toBe("not_applicable");

    const applicable = { ...responses, metal_allergy: "yes" };
    expect(findMissingRequiredAnswers(applicable)).toContain(question.key);
    expect(reviewAnswerState(question, { ...answered, ...applicable }, "submitted")).toBe("answered");
  });

  it("reads ancestor conditions from the same catalogue as the question", () => {
    const step = stepById(3)!;
    const question = step.questions.find((q) => q.key === "metal_allergy_other_text")!;
    const steps = [{ ...step, questions: step.questions.map((q) => q.key === "metal_allergy_types"
      ? { ...q, conditional: { whenKey: "latex_allergy", whenEquals: ["yes"] } }
      : q) }];
    const responses = { metal_allergy: "yes", metal_allergy_types: ["other"], latex_allergy: "no" };
    expect(visibleQuestionsForStep(3, responses, steps)).not.toContainEqual(question);
    expect(findMissingRequiredAnswers(responses, steps)).not.toContain(question.key);
    expect(reviewAnswerState(question, responses, "reviewed", steps)).toBe("not_applicable");
  });

  it("returns nothing for an unknown step id", () => {
    expect(visibleQuestionsForStep(999, {})).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe("required / email / date validation matches the original wizard", () => {
  it("agrees on the full error map for every step and every response map", () => {
    let withErrors = 0;
    let withoutErrors = 0;
    for (const map of MAPS) {
      for (const step of INTAKE_STEPS) {
        const visible = visibleQuestionsForStep(step.id, map);
        const shared = validateVisibleAnswers(visible, map, NOW);
        const original = validateStepOriginal(visible, map, NOW);
        expect(
          shared,
          `validation drift on step ${step.id} with ${JSON.stringify(map).slice(0, 120)}`,
        ).toEqual(original);
        if (Object.keys(original).length > 0) withErrors += 1;
        else withoutErrors += 1;
      }
    }
    expect(withErrors).toBeGreaterThan(0);
    expect(withoutErrors).toBeGreaterThan(0);
  });

  it("produces each distinct error message at least once", () => {
    const seen = new Set<string>();
    for (const map of MAPS) {
      for (const step of INTAKE_STEPS) {
        const visible = visibleQuestionsForStep(step.id, map);
        for (const msg of Object.values(validateVisibleAnswers(visible, map, NOW))) {
          seen.add(msg);
        }
      }
    }
    expect(seen).toContain(ANSWER_ERROR_COPY.required);
    expect(seen).toContain(ANSWER_ERROR_COPY.confirm);
    expect(seen).toContain(ANSWER_ERROR_COPY.email);
    expect(seen).toContain(ANSWER_ERROR_COPY.date);
  });

  it("email rule: shape only, trimmed", () => {
    expect(isValidIntakeEmail("dana@example.com")).toBe(true);
    expect(isValidIntakeEmail("  dana@example.com ")).toBe(true);
    expect(isValidIntakeEmail("dana@example")).toBe(false);
    expect(isValidIntakeEmail("dana example.com")).toBe(false);
    expect(isValidIntakeEmail("")).toBe(false);
  });

  it("date rule: parseable, year >= 1900, not in the future", () => {
    expect(isValidIntakeDate("1990-04-02", NOW)).toBe(true);
    expect(isValidIntakeDate("1899-12-31", NOW)).toBe(false);
    expect(isValidIntakeDate("3000-01-01", NOW)).toBe(false);
    expect(isValidIntakeDate("nonsense", NOW)).toBe(false);
  });

  it("isAnswerProvided is exported and matches its documented rules", () => {
    const multi = { key: "m", type: "multi_select", label: "" } as Question;
    const check = { key: "c", type: "checkbox", label: "" } as Question;
    const text = { key: "t", type: "short_text", label: "" } as Question;
    expect(isAnswerProvided(multi, ["a"])).toBe(true);
    expect(isAnswerProvided(multi, [])).toBe(false);
    expect(isAnswerProvided(check, true)).toBe(true);
    expect(isAnswerProvided(check, "true")).toBe(false);
    expect(isAnswerProvided(text, " x ")).toBe(true);
    expect(isAnswerProvided(text, "   ")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("the practitioner-enterable / client-owned step split", () => {
  it("the acknowledgements step is the last step", () => {
    expect(ACKNOWLEDGEMENTS_STEP_ID).toBe(INTAKE_STEPS[INTAKE_STEPS.length - 1].id);
    expect(ACKNOWLEDGEMENTS_STEP_ID).toBe(TOTAL_STEPS);
  });

  it("every step except the acknowledgements step is practitioner-enterable", () => {
    expect(PRACTITIONER_ENTERABLE_STEPS.map((s) => s.id)).toEqual(
      INTAKE_STEPS.filter((s) => s.id !== ACKNOWLEDGEMENTS_STEP_ID).map((s) => s.id),
    );
    expect(PRACTITIONER_ENTERABLE_STEPS.length).toBe(INTAKE_STEPS.length - 1);
  });

  it("the acknowledgements step is entirely required checkboxes", () => {
    const step = stepById(ACKNOWLEDGEMENTS_STEP_ID)!;
    expect(step.questions.length).toBeGreaterThan(0);
    for (const q of step.questions) {
      expect(q.type).toBe("checkbox");
      expect(q.required).toBe(true);
    }
  });

  it("no practitioner-enterable step contains a checkbox", () => {
    // If one ever does, it becomes client-owned automatically (proved in
    // entry-provenance.test.ts) — this asserts today's shape so the change
    // is noticed rather than silently reducing what a practitioner can enter.
    for (const s of PRACTITIONER_ENTERABLE_STEPS) {
      for (const q of s.questions) {
        expect(q.type).not.toBe("checkbox");
      }
    }
  });
});


import { intakeRevision } from "@/lib/intake/revision";
import { writeIntakeRevision } from "@/lib/intake/write-revision";

describe("0243 revision and governed write response boundary", () => {
  it.each([undefined, null, "", "00", "-1", "1.5", "1e2", "9223372036854775808", -1, Number.MAX_SAFE_INTEGER + 1])(
    "refuses missing or lossy revision %j", (value) => { expect(intakeRevision(value)).toBeNull(); },
  );
  it("round-trips legacy zero and full bigint strings without inventing missing zero", () => {
    expect(intakeRevision(0)).toBe("0");
    expect(intakeRevision("9223372036854775807")).toBe("9223372036854775807");
  });
  const input = { intakeId: "intake", studioId: "studio-A", clientId: "client-A", expectedRevision: "4", responses: { legal_name: "Synthetic" }, step: 1, operation: "save" as const };
  it("passes only resolved scope, validated responses and explicit revision to the one governed command", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ outcome: "saved", new_revision: "5" }], error: null });
    expect(await writeIntakeRevision({ rpc } as never, input)).toEqual({ ok: true, revision: "5", outcome: "saved" });
    expect(rpc).toHaveBeenCalledWith("write_intake_revision", {
      p_intake_id: "intake", p_studio_id: "studio-A", p_client_id: "client-A", p_expected_revision: "4",
      p_responses: input.responses, p_step: 1, p_operation: "save", p_profile: {},
    });
  });
  it.each(["conflict", "terminal"])("%s never claims the new payload was saved", async (outcome) => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ outcome, new_revision: null }], error: null });
    const result = await writeIntakeRevision({ rpc } as never, input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe(outcome);
  });
  it.each([null, [], [{ outcome: "saved", new_revision: "4" }], [{ outcome: "saved", new_revision: "garbage" }], [{ outcome: "submitted", new_revision: "5" }], [{ outcome: "not_available", new_revision: "private-revision" }]])(
    "fails closed on an incomplete or wrong-operation response %j", async (data) => {
      const rpc = vi.fn().mockResolvedValue({ data, error: null });
      expect((await writeIntakeRevision({ rpc } as never, input)).ok).toBe(false);
    },
  );
  it("refuses an invalid explicit counter without calling a writer", async () => {
    const rpc = vi.fn();
    expect((await writeIntakeRevision({ rpc } as never, { ...input, expectedRevision: "invalid" })).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("database errors and throws fail closed without returning database/private text", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: "PRIVATE" } });
    expect(JSON.stringify(await writeIntakeRevision({ rpc } as never, input))).not.toContain("PRIVATE");
    rpc.mockRejectedValue(new Error("PRIVATE"));
    expect(JSON.stringify(await writeIntakeRevision({ rpc } as never, input))).not.toContain("PRIVATE");
  });
});

// CLN-008: the shipped issue document is the authority for known rows, even
// after the current catalogue is edited. Legacy NULL is deliberately different.
describe("0246 issued questionnaire authority", () => {
  it("pins the full TS catalogue, deterministic digest and exact migration literal", async () => {
    const { ISSUED_QUESTIONNAIRE } = await import("@/lib/intake/questionnaire");
    const { createHash } = await import("node:crypto");
    const { readFileSync } = await import("node:fs");
    const canonical = (v: unknown): string => {
      if (v === null || typeof v !== "object") return JSON.stringify(v);
      if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
      return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
    };
    expect(ISSUED_QUESTIONNAIRE.catalogue.steps).toEqual(INTAKE_STEPS);
    expect(ISSUED_QUESTIONNAIRE.content_digest).toBe(createHash("sha256").update(canonical(ISSUED_QUESTIONNAIRE.catalogue)).digest("hex"));
    expect(ISSUED_QUESTIONNAIRE.catalogue_version).toBe(`hone-intake-${ISSUED_QUESTIONNAIRE.content_digest}`);
    const sql = readFileSync("supabase/migrations/0246_intake_questionnaire_snapshot.sql", "utf8");
    expect(JSON.parse(sql.match(/\$catalogue\$([\s\S]*?)\$catalogue\$/)![1])).toEqual(ISSUED_QUESTIONNAIRE);
  });

  it("keeps issued labels, options, required and conditional rules when current wording/rules change", async () => {
    const { ISSUED_QUESTIONNAIRE, questionnaireForRow } = await import("@/lib/intake/questionnaire");
    const { findMissingRequiredAnswers } = await import("@/lib/intake/questions");
    const original = JSON.parse(JSON.stringify(ISSUED_QUESTIONNAIRE));
    const current = INTAKE_STEPS.flatMap(s => s.questions).find(q => q.key === "diabetes_type")!;
    const before = { ...current };
    try {
      Object.assign(current, { label: "Different current wording", required: false, options: [{ value: "new", label: "New option" }], conditional: { whenKey: "new_parent", whenEquals: ["yes"] } });
      const issued = questionnaireForRow(original);
      expect(issued.kind).toBe("known");
      const historic = issued.steps.flatMap(s => s.questions).find(q => q.key === "diabetes_type")!;
      expect(historic).toEqual(before);
      expect(findMissingRequiredAnswers({ medical_conditions: ["diabetes"] }, issued.steps)).toContain("diabetes_type");
      expect(findMissingRequiredAnswers({ medical_conditions: ["diabetes"] })).not.toContain("diabetes_type");
      expect(findInvalidChoiceAnswers({ medical_conditions: ["diabetes"], diabetes_type: "type_1" }, issued.steps)).not.toContain("diabetes_type");
      expect(visibleQuestionsForStep(3, { medical_conditions: ["diabetes"] }, issued.steps).map(q => q.key)).toContain("diabetes_type");
    } finally { Object.assign(current, before); }
  });

  it("distinguishes NULL legacy from missing, forged, recursive or unsupported known documents", async () => {
    const { ISSUED_QUESTIONNAIRE, questionnaireForRow } = await import("@/lib/intake/questionnaire");
    expect(questionnaireForRow(null).kind).toBe("legacy");
    const changed = JSON.parse(JSON.stringify(ISSUED_QUESTIONNAIRE));
    changed.catalogue.steps[0].questions[0].label = "Caller text";
    const cycle: Record<string, unknown> = {}; cycle.catalogue = cycle;
    for (const value of [undefined, {}, [], "legacy", cycle, changed,
      { ...ISSUED_QUESTIONNAIRE, schema_version: 99 }, { ...ISSUED_QUESTIONNAIRE, content_digest: "forged" },
      { ...ISSUED_QUESTIONNAIRE, catalogue_version: "forged" }, { ...ISSUED_QUESTIONNAIRE, extra: true }]) {
      const decoded = questionnaireForRow(value);
      expect(decoded.kind).toBe("invalid");
      expect(decoded.steps).toEqual([]);
    }
    expect(Object.isFrozen(ISSUED_QUESTIONNAIRE.catalogue.steps[0].questions[0])).toBe(true);
  });
});
