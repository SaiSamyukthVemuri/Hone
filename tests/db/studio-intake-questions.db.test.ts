import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { standardDefinition, topLevelKeys } from "@/lib/intake/intake-form";

// 0468 owner questions, as 0503 carries them: a migrated 0468 configuration is a v2 version, owner edits publish v3
// versions, and every intake keeps the copy it was issued with.
const question = () => ({ key: `studio_${randomUUID()}`, label: "Anything else we should know?", type: "long_text", required: false });
const BASE = ISSUED_QUESTIONNAIRE.catalogue_version;

let configured: SeededStudio;
let plain: SeededStudio;

async function issue(studio: SeededStudio) {
  const { rows } = await adminQuery(
    `insert into public.client_intake_forms (studio_id, client_id) values ($1, $2) returning id, questionnaire_snapshot`,
    [studio.studioId, studio.clientId],
  );
  return rows[0] as { id: string; questionnaire_snapshot: Record<string, unknown> };
}
const studioQuestionsOf = (snapshot: unknown) =>
  questionnaireForRow(snapshot).steps.flatMap(s => s.questions).filter(q => q.key.startsWith("studio_"));

beforeAll(async () => {
  configured = await seedStudio("intake-questions-on");
  plain = await seedStudio("intake-questions-off");
});
afterAll(closePool);

describe("0468 studio intake questions under 0503", () => {
  it("pins a migrated 0468 configuration's v2 copy into a newly issued intake", async () => {
    const q = question();
    const v2 = { schema_version: 2, base_version: BASE, catalogue_version: `studio_${randomUUID()}`, studio_questions: [q] };
    await adminQuery(
      `insert into public.studio_intake_form_versions (studio_id, version_number, definition, action) values ($1, 1, $2::jsonb, 'migrated_0468')`,
      [configured.studioId, JSON.stringify(v2)],
    );
    const { questionnaire_snapshot } = await issue(configured);
    expect(questionnaire_snapshot).toEqual(v2);
    expect(studioQuestionsOf(questionnaire_snapshot)).toEqual([q]);
  });

  it("keeps an issued intake on its own wording and order after the owner edits the form", async () => {
    const owner = await seedStudio("intake-questions-versions");
    const first = { ...question(), label: "Any events coming up?" };
    const second = { ...question(), label: "Preferred appointment time?", required: true };
    const treatment = topLevelKeys(questionnaireForRow(ISSUED_QUESTIONNAIRE).steps[1]).map(key => ({ key }));
    const publish = (expected: number, items: unknown[]) => adminQuery(
      `select public.publish_studio_intake_form($1, $2, $3, $4::jsonb, 'publish')`,
      [owner.studioId, owner.practitionerId, expected, JSON.stringify({
        ...standardDefinition(BASE), catalogue_version: `form_${randomUUID()}`, questions: { treatment: [...treatment, ...items] },
      })],
    );
    await publish(0, [first, second]);
    const issued = await issue(owner);
    await publish(1, [{ ...second, required: false }, { ...first, label: "Any weddings or events coming up?" }]);
    const later = await issue(owner);

    const { rows: [kept] } = await adminQuery(
      `select questionnaire_snapshot from public.client_intake_forms where id = $1`, [issued.id],
    );
    expect(studioQuestionsOf(kept.questionnaire_snapshot)).toEqual([first, second]);
    expect(studioQuestionsOf(later.questionnaire_snapshot).map(q => q.label)).toEqual(["Preferred appointment time?", "Any weddings or events coming up?"]);
  });

  it("gives a studio without a form the standard copy", async () => {
    expect((await issue(plain)).questionnaire_snapshot).toEqual(standardDefinition(BASE));
  });

  it("refuses a caller-supplied snapshot and any later change to a pinned one", async () => {
    await expect(adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id, questionnaire_snapshot) values ($1, $2, '{"schema_version":2}'::jsonb)`,
      [plain.studioId, plain.clientId],
    )).rejects.toThrow(/Unsupported issued questionnaire/);
    await expect(adminQuery(
      `update public.client_intake_forms set questionnaire_snapshot = null where studio_id = $1`,
      [configured.studioId],
    )).rejects.toThrow(/immutable/);
  });

  it("keeps the owner's configuration away from browser roles", async () => {
    await expect(userQuery(configured.userId, `select questions from public.studio_intake_questions`))
      .rejects.toThrow(/permission denied/);
  });
});
