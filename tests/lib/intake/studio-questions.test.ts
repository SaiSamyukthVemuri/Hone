import { replayPair } from "../../helpers/replay";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { findMissingRequiredAnswers, INTAKE_STEPS } from "@/lib/intake/questions";
import { sanitizeQuestionResponses } from "@/lib/intake/responses";
import { studioAnswerError, studioQuestions } from "@/lib/intake/studio-questions";
import { buildIntakeQuestionnaireCatalogue, type IntakeExportSource } from "@/lib/export/intake-forms";
import { saveStudioQuestions } from "@/app/(app)/settings/forms/intake-preview/actions";

const mocks = vi.hoisted(() => ({
  getCurrentPractitionerWithStudio: vi.fn(),
  createAdminClient: vi.fn(),
}));
vi.mock("@/lib/supabase/queries", () => mocks);
vi.mock("@/lib/supabase/admin-server", () => mocks);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const key = "studio_54b13a64-b13c-4eb6-92ce-a57cd1ae631e";
const question = { key, label: "How can we help?", type: "short_text", required: true };
const snapshot = {
  schema_version: 2,
  base_version: ISSUED_QUESTIONNAIRE.catalogue_version,
  catalogue_version: "studio_86d15003-292e-4861-b11a-f8bdc7688299",
  studio_questions: [question],
};

describe("studio questionnaire issue and history", () => {
  it("keeps the pinned base and all existing required answers", () => {
    const sql = readFileSync("supabase/migrations/0468_studio_intake_questions.sql", "utf8");
    expect(sql).toContain(snapshot.base_version);
    const { steps } = questionnaireForRow(snapshot);
    expect(steps[1].questions.at(-1)).toEqual(question);
    expect(steps.slice(2)).toEqual(INTAKE_STEPS.slice(2));
    expect(findMissingRequiredAnswers({}, steps)).toEqual(expect.arrayContaining([...findMissingRequiredAnswers({}), key]));
    expect(findMissingRequiredAnswers({ [key]: "   " }, steps)).toContain(key);
    expect(findMissingRequiredAnswers({ [key]: "Thanks" }, steps)).not.toContain(key);
    expect(questionnaireForRow(null).steps).toEqual(INTAKE_STEPS);
    expect(questionnaireForRow(ISSUED_QUESTIONNAIRE).steps).toEqual(INTAKE_STEPS);
  });

  it("rejects unrecognized bases, duplicate prompts, unknown fields and reserved keys", () => {
    expect(questionnaireForRow({ ...snapshot, base_version: "unknown" }).kind).toBe("invalid");
    expect(questionnaireForRow({ ...snapshot, studio_questions: [{ ...question, key: "email" }] }).kind).toBe("invalid");
    expect(studioQuestions([question, { ...question, key: snapshot.catalogue_version }])).toBeNull();
    expect(studioQuestions([{ ...question, type: "checkbox" }])).toBeNull();
    expect(studioQuestions([{ ...question, conditional: {} }])).toBeNull();
    expect(studioQuestions([{ ...question, required: "yes" }])).toBeNull();
  });

  it("admits only issued answers, including on drafts", () => {
    const { steps } = questionnaireForRow(snapshot);
    const answers = { [key]: "OK", studio_unissued: true, [key + "_notes"]: "unexpected" };
    expect(sanitizeQuestionResponses(answers, steps)).toEqual({ [key]: "OK" });
    expect(sanitizeQuestionResponses(answers, INTAKE_STEPS)).toEqual({});
    expect(studioAnswerError(answers, steps)).toBeNull();
    expect(studioAnswerError({ [key]: {} }, steps)).toBeTruthy();
    expect(studioAnswerError({ [key]: "a".repeat(251) }, steps)).toBeTruthy();
    const binary = questionnaireForRow({ ...snapshot, studio_questions: [{ ...question, type: "yes_no" }] });
    expect(studioAnswerError({ [key]: "maybe" }, binary.steps)).toBeTruthy();
    expect(studioAnswerError({ [key]: "no" }, binary.steps)).toBeNull();
  });

  it("preserves distinct revisions for the export manifest", () => {
    const second = { ...snapshot, catalogue_version: key, studio_questions: [{ ...question, label: "Updated?" }] };
    const rows = [snapshot, second].map(questionnaire_snapshot => ({ questionnaire_snapshot } as IntakeExportSource));
    const { questionnaires } = buildIntakeQuestionnaireCatalogue(rows);
    expect(questionnaires).toHaveLength(2);
    expect(questionnaires[0].steps).toEqual(questionnaireForRow(snapshot).steps);
    expect(questionnaires[1].steps).toEqual(questionnaireForRow(second).steps);
  });

  it("rejects non-owners before write access", async () => {
    mocks.getCurrentPractitionerWithStudio.mockResolvedValue({ practitioner: { role: "practitioner", active: true } });
    expect((await saveStudioQuestions([question], null)).error).toContain("owner");
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("uses the owner's studio and rejects a stale editor", async () => {
    const table = {
      from: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    };
    mocks.getCurrentPractitionerWithStudio.mockResolvedValue({ practitioner: { role: "owner", active: true }, studio: { id: "studio-a" } });
    mocks.createAdminClient.mockReturnValue(table);
    const version = snapshot.catalogue_version.slice(7);
    expect((await saveStudioQuestions([question], version)).error).toContain("Refresh");
    expect(table.eq).toHaveBeenCalledWith("studio_id", "studio-a");
    expect(table.eq).toHaveBeenCalledWith("revision", version);
  });
});

it("seed 6406 preserves the winning intake question revision on a stale simultaneous save", async () => {
  mocks.getCurrentPractitionerWithStudio.mockResolvedValue({ practitioner: { role: "owner", active: true }, studio: { id: "studio-a" } });
  const rows = new Map<string, { revision: string; questions: unknown[] }>();
  mocks.createAdminClient.mockReturnValue({ from: () => ({
    insert: (row: { studio_id: string; revision: string; questions: unknown[] }) => ({
      select: () => ({ maybeSingle: async () => {
        if (rows.has(row.studio_id)) return { error: { code: "23505" } };
        rows.set(row.studio_id, row);
        return { data: row };
      } }),
    }),
  }) });
  const results = await replayPair(() => saveStudioQuestions([question], null));
  expect(rows.get("studio-a")?.questions).toEqual([question]);
  expect(results).toContainEqual({ revision: rows.get("studio-a")?.revision });
  expect(results.filter(result => result.error)).toHaveLength(1);
});
