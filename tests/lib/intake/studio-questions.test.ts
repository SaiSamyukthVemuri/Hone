import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { findMissingRequiredAnswers, INTAKE_STEPS } from "@/lib/intake/questions";
import { sanitizeQuestionResponses } from "@/lib/intake/responses";
import { studioAnswerError, studioQuestions } from "@/lib/intake/studio-questions";
import { buildIntakeQuestionnaireCatalogue, type IntakeExportSource } from "@/lib/export/intake-forms";
import { publishIntakeForm } from "@/app/(app)/settings/forms/intake-preview/actions";
import { definitionOf, editableForm } from "@/lib/intake/intake-form-edit";

const mocks = vi.hoisted(() => ({
  getCurrentPractitionerWithStudio: vi.fn(),
  createAdminClient: vi.fn(),
  intakeCustomizationFor: vi.fn(),
}));
vi.mock("@/app/(app)/settings/forms/intake-preview/rollout", () => mocks);
vi.mock("@/lib/supabase/queries", () => mocks);
vi.mock("@/lib/supabase/admin-server", () => mocks);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const INTAKE_BASE = questionnaireForRow(ISSUED_QUESTIONNAIRE).steps;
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
    const form = editableForm(snapshot, INTAKE_BASE);
    expect((await publishIntakeForm(form, 0, "publish")).error).toContain("owner");
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it("refuses standard-question changes without the rollout, before any write", async () => {
    mocks.getCurrentPractitionerWithStudio.mockResolvedValue({ practitioner: { id: "p-1", role: "owner", active: true }, studio: { id: "studio-a" } });
    mocks.intakeCustomizationFor.mockResolvedValue(false);
    const rpc = vi.fn();
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    mocks.createAdminClient.mockReturnValue({ rpc, from: () => ({ select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle }) }) }) }) }) });
    const form = editableForm(null, INTAKE_BASE);
    form.questions.personal = form.questions.personal.map(item => item.key === "address" ? { ...item, hidden: true as const } : item);
    expect((await publishIntakeForm(form, 0, "publish")).error).toContain("not available");
    expect(mocks.intakeCustomizationFor).toHaveBeenCalledWith("studio-a");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps a published customization once the rollout is off, and still lets the owner change their own questions (HON-133)", async () => {
    vi.clearAllMocks();
    const published = editableForm(null, INTAKE_BASE);
    published.questions.personal = published.questions.personal.map(item => item.key === "address" ? { ...item, hidden: true as const } : item);
    const publishedDefinition = definitionOf(published, ISSUED_QUESTIONNAIRE.catalogue_version, "form_published", INTAKE_BASE);
    const rpc = vi.fn().mockResolvedValue({ data: 4, error: null });
    const maybeSingle = vi.fn().mockResolvedValue({ data: { version_number: 3, definition: publishedDefinition }, error: null });
    const eq = vi.fn(() => ({ order: () => ({ limit: () => ({ maybeSingle }) }) }));
    const from = vi.fn(() => ({ select: () => ({ eq }) }));
    mocks.getCurrentPractitionerWithStudio.mockResolvedValue({ practitioner: { id: "p-1", role: "owner", active: true }, studio: { id: "studio-a" } });
    mocks.intakeCustomizationFor.mockResolvedValue(false);
    mocks.createAdminClient.mockReturnValue({ rpc, from });

    const ownQuestion = editableForm(publishedDefinition, INTAKE_BASE);
    ownQuestion.questions.treatment = [...ownQuestion.questions.treatment, question];
    expect(await publishIntakeForm(ownQuestion, 3, "publish")).toEqual({ version: 4 });
    expect(from).toHaveBeenCalledWith("studio_intake_form_versions");
    expect(eq).toHaveBeenCalledWith("studio_id", "studio-a");
    expect(rpc.mock.calls[0]![1].p_definition.questions.personal).toEqual(publishedDefinition.questions.personal);

    rpc.mockClear();
    const elsewhere = editableForm(publishedDefinition, INTAKE_BASE);
    elsewhere.questions.medical = [...elsewhere.questions.medical, question];
    expect((await publishIntakeForm(elsewhere, 3, "publish")).error).toContain("not available");
    expect(rpc).not.toHaveBeenCalled();

    const standardChange = editableForm(publishedDefinition, INTAKE_BASE);
    standardChange.questions.personal = standardChange.questions.personal.map(item => item.key === "pronouns" ? { ...item, hidden: true as const } : item);
    expect((await publishIntakeForm(standardChange, 3, "publish")).error).toContain("not available");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("publishes the owner's own questions for the owner's studio and reports a stale editor", async () => {
    vi.clearAllMocks();
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: "40001" } });
    mocks.getCurrentPractitionerWithStudio.mockResolvedValue({ practitioner: { id: "p-1", role: "owner", active: true }, studio: { id: "studio-a" } });
    mocks.intakeCustomizationFor.mockResolvedValue(false);
    mocks.createAdminClient.mockReturnValue({ rpc });
    expect((await publishIntakeForm(editableForm(snapshot, INTAKE_BASE), 2, "publish")).error).toContain("Refresh");
    const [name, args] = rpc.mock.calls[0]!;
    expect(name).toBe("publish_studio_intake_form");
    expect(args).toMatchObject({ p_studio: "studio-a", p_actor: "p-1", p_expected_version: 2, p_action: "publish" });
    expect(args.p_definition.questions.treatment.at(-1)).toEqual(question);
    expect(mocks.intakeCustomizationFor).not.toHaveBeenCalled();
  });
});
