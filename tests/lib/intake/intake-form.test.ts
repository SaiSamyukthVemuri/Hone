import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { findMissingRequiredAnswers } from "@/lib/intake/questions";
import { FITZ_QUESTION_KEYS } from "@/lib/intake/fitzpatrick";
import { buildIntakeQuestionnaireCatalogue, type IntakeExportSource } from "@/lib/export/intake-forms";
import {
  STANDARD_QUESTION_POLICY, allows, standardDefinition, topLevelKeys,
} from "@/lib/intake/intake-form";

const BASE = ISSUED_QUESTIONNAIRE.catalogue_version;
const base = questionnaireForRow(ISSUED_QUESTIONNAIRE).steps;
const form = (change: Record<string, unknown> = {}) => ({
  ...standardDefinition(BASE), catalogue_version: "form_11111111-1111-4111-8111-111111111111", ...change,
});
const keys = (section: number) => topLevelKeys(base.find(s => s.id === section)!).map(key => ({ key } as Record<string, unknown>));
const withItem = (section: number, key: string, change: Record<string, unknown>) =>
  keys(section).map(item => item.key === key ? { ...item, ...change } : item);
const read = (row: unknown) => questionnaireForRow(row);
const labels = (row: unknown, step: number) => read(row).steps.find(s => s.id === step)!.questions.map(q => q.key);

describe("v3 intake form copies", () => {
  it("renders the standard copy exactly like the issued questionnaire", () => {
    const copy = read(standardDefinition(BASE));
    expect(copy.kind).toBe("known");
    expect(copy.steps.map(({ id, title, questions }) => ({ id, title, questions })))
      .toEqual(base.map(({ id, title, questions }) => ({ id, title, questions })));
    expect([...copy.clientOwnedKeys]).toEqual(expect.arrayContaining([...read(ISSUED_QUESTIONNAIRE).clientOwnedKeys]));
  });

  it("hides, rewords and relaxes the questions Sam allowed", () => {
    const row = form({ questions: {
      personal: withItem(1, "address", { hidden: true }),
      treatment: withItem(2, "hair_growth_duration", { label: "When did the hair growth start?", required: false }),
      skin: withItem(4, "skin_sensitivity", { hidden: true }).map(i => i.key === "hair_color_in_treatment_area" ? { ...i, required: false } : i),
    } });
    const steps = read(row).steps;
    expect(labels(row, 1)).not.toContain("address");
    const hair = steps[1].questions.find(q => q.key === "hair_growth_duration")!;
    expect(hair).toMatchObject({ label: "When did the hair growth start?", required: false });
    const missing = findMissingRequiredAnswers({}, steps);
    expect(missing).not.toEqual(expect.arrayContaining(["address"]));
    for (const key of ["address", "hair_growth_duration", "skin_sensitivity", "hair_color_in_treatment_area"]) expect(missing).not.toContain(key);
    expect(missing).toEqual(expect.arrayContaining(["legal_name", "medical_conditions", "fitz_eye_color", "ack_accurate"]));
  });

  it("hides a parent question together with its follow-ups", () => {
    const row = form({ questions: { treatment: withItem(2, "other_methods", { hidden: true }) } });
    expect(labels(row, 2)).not.toEqual(expect.arrayContaining(["other_methods"]));
    for (const key of ["other_methods", "most_recent_method", "most_recent_method_recency"]) expect(labels(row, 2)).not.toContain(key);
    expect(findMissingRequiredAnswers({}, read(row).steps)).not.toContain("other_methods");
  });

  it("keeps follow-ups directly after a moved parent", () => {
    const items = keys(2);
    const moved = [items.find(i => i.key === "other_methods")!, ...items.filter(i => i.key !== "other_methods")];
    expect(labels(form({ questions: { treatment: moved } }), 2).slice(0, 3))
      .toEqual(["other_methods", "most_recent_method", "most_recent_method_recency"]);
  });

  it("reorders the middle sections and numbers steps by position", () => {
    const steps = read(form({ section_order: ["personal", "skin", "treatment", "medical", "acknowledgements"] })).steps;
    expect(steps.map(s => s.id)).toEqual([1, 2, 3, 4, 5]);
    expect(steps.map(s => s.title)).toEqual(["Personal information", "Skin and treatment area", "Treatment goals and history", "Medical history", "Acknowledgments"]);
  });

  it("places owner questions in any of the first four sections", () => {
    const studio = { key: "studio_22222222-2222-4222-8222-222222222222", label: "Parking needed?", type: "yes_no", required: false };
    expect(labels(form({ questions: { medical: [...keys(3), studio] } }), 3).at(-1)).toBe(studio.key);
  });

  it.each([
    ["rewording a medical question", { questions: { medical: withItem(3, "medical_conditions", { label: "Anything?" }) } }],
    ["hiding a Fitzpatrick question", { questions: { skin: withItem(4, "fitz_eye_color", { hidden: true }) } }],
    ["making a scarring question optional", { questions: { skin: withItem(4, "scarring_tendency", { required: false }) } }],
    ["swapping two locked questions", { questions: { skin: (() => { const k = keys(4); const a = k.findIndex(i => i.key === "fitz_eye_color"); [k[a], k[a + 1]] = [k[a + 1], k[a]]; return k; })() } }],
    ["dropping a standard question", { questions: { personal: keys(1).filter(i => i.key !== "address") } }],
    ["moving a question to another section", { questions: { personal: [...keys(1), { key: "skin_sensitivity" }] } }],
    ["listing a follow-up question", { questions: { treatment: [...keys(2), { key: "most_recent_method" }] } }],
    ["acknowledgements not last", { section_order: ["personal", "treatment", "medical", "acknowledgements", "skin"] }],
    ["personal not first", { section_order: ["treatment", "personal", "medical", "skin", "acknowledgements"] }],
    ["editing acknowledgements", { questions: { acknowledgements: keys(5) } }],
    ["an unknown override field", { questions: { personal: withItem(1, "address", { helpText: "x" }) } }],
    ["a multi-line label", { questions: { personal: withItem(1, "address", { label: "a\nb" }) } }],
    ["a bad form version", { catalogue_version: "studio_x" }],
    ["a non-object entry beside every standard question", { questions: { personal: [...keys(1), null] } }],
    ["a keyless entry beside every standard question", { questions: { personal: [...keys(1), 7] } }],
  ])("refuses %s", (_, change) => {
    expect(read(form(change as Record<string, unknown>)).kind).toBe("invalid");
  });

  it("refuses another base or an extra field", () => {
    expect(read({ ...standardDefinition(BASE), base_version: "hone-intake-other" }).kind).toBe("invalid");
    expect(read({ ...standardDefinition(BASE), extra: 1 }).kind).toBe("invalid");
  });

  it("exports v3 steps for each distinct form", () => {
    const row = form({ questions: { personal: withItem(1, "address", { hidden: true }) } });
    const { questionnaires } = buildIntakeQuestionnaireCatalogue([{ questionnaire_snapshot: row } as IntakeExportSource]);
    expect(questionnaires[0].steps).toEqual(read(row).steps);
  });
});

describe("standard question policy", () => {
  const issued = ISSUED_QUESTIONNAIRE.catalogue.steps.flatMap(s => s.questions as ReadonlyArray<{ key: string; conditional?: unknown }>);

  it("covers every top-level question and no follow-up", () => {
    expect(Object.keys(STANDARD_QUESTION_POLICY).sort()).toEqual(issued.filter(q => !q.conditional).map(q => q.key).sort());
  });

  it("never unlocks a scoring, review-flag or allergy question", () => {
    const flagged = [...readFileSync("lib/intake/review-flags.ts", "utf8").matchAll(/questionKey: "([a-z_]+)"/g)].map(m => m[1]);
    const protectedKeys = new Set([...FITZ_QUESTION_KEYS, ...flagged, "has_allergies", "metal_allergy", "latex_allergy", "anesthetic_allergy", "taking_prescriptions"]);
    expect(flagged).toContain("scarring_tendency");
    for (const key of protectedKeys) {
      if (!STANDARD_QUESTION_POLICY[key]) continue;
      expect(allows(key, "label") || allows(key, "hide") || allows(key, "required"), key).toBe(false);
    }
    expect(protectedKeys.has("skin_sensitivity")).toBe(false);
  });

  it("opens exactly the questions Sam approved", () => {
    const open = Object.keys(STANDARD_QUESTION_POLICY).filter(k => allows(k, "hide")).sort();
    expect(open).toEqual([
      "address", "had_electrolysis", "hair_color_in_treatment_area", "hair_growth_duration", "hair_texture_in_treatment_area",
      "other_methods", "outcome_hoped", "preferred_name", "pronouns", "referral_source", "regular_spf_use", "skin_sensitivity",
    ]);
  });

  it("keeps lock reasons short and plain", () => {
    for (const policy of Object.values(STANDARD_QUESTION_POLICY)) {
      if ("locked" in policy) {
        expect(policy.locked.length).toBeLessThanOrEqual(64);
        expect(policy.locked).not.toMatch(/[—_]/);
      }
    }
  });
});
