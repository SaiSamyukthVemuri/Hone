import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { questionnaireForRow } from "@/lib/intake/questionnaire";

// 0468: an intake issued after the owner saves questions pins them into its own snapshot; earlier
// and unconfigured intakes keep the base questionnaire (NULL snapshot).
const question = () => ({ key: `studio_${randomUUID()}`, label: "Anything else we should know?", type: "long_text", required: false });

let configured: SeededStudio;
let plain: SeededStudio;

async function issue(studio: SeededStudio) {
  const { rows } = await adminQuery(
    `insert into public.client_intake_forms (studio_id, client_id) values ($1, $2) returning questionnaire_snapshot`,
    [studio.studioId, studio.clientId],
  );
  return rows[0].questionnaire_snapshot as Record<string, unknown> | null;
}

beforeAll(async () => {
  configured = await seedStudio("intake-questions-on");
  plain = await seedStudio("intake-questions-off");
});
afterAll(closePool);

describe("0468 studio intake questions", () => {
  it("pins the studio's saved questions into a newly issued intake", async () => {
    const before = await issue(configured);
    expect(before).toBeNull();
    const q = question();
    const { rows } = await adminQuery(
      `insert into public.studio_intake_questions (studio_id, questions) values ($1, $2::jsonb) returning revision`,
      [configured.studioId, JSON.stringify([q])],
    );
    const snapshot = await issue(configured);
    expect(snapshot).toMatchObject({
      schema_version: 2,
      catalogue_version: `studio_${rows[0].revision}`,
      studio_questions: [q],
    });
  });

  it("keeps an issued intake on its own wording and order after the owner edits the form", async () => {
    const owner = await seedStudio("intake-questions-versions");
    const first = { ...question(), label: "Any events coming up?" };
    const second = { ...question(), label: "Preferred appointment time?", required: true };
    const { rows: [v1] } = await adminQuery(
      `insert into public.studio_intake_questions (studio_id, questions) values ($1, $2::jsonb) returning revision`,
      [owner.studioId, JSON.stringify([first, second])],
    );
    const { rows: [issued] } = await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id) values ($1, $2) returning id`,
      [owner.studioId, owner.clientId],
    );
    const edited = [{ ...second, required: false }, { ...first, label: "Any weddings or events coming up?" }];
    const { rows: [v2] } = await adminQuery(
      `update public.studio_intake_questions set revision = gen_random_uuid(), questions = $2::jsonb
       where studio_id = $1 and revision = $3 returning revision`,
      [owner.studioId, JSON.stringify(edited), v1.revision],
    );
    const later = await issue(owner);

    const { rows: [kept] } = await adminQuery(
      `select questionnaire_snapshot from public.client_intake_forms where id = $1`, [issued.id],
    );
    const studioLabels = (snapshot: unknown) =>
      questionnaireForRow(snapshot).steps[1].questions.filter(q => q.key.startsWith("studio_"));
    expect(kept.questionnaire_snapshot.catalogue_version).toBe(`studio_${v1.revision}`);
    expect(studioLabels(kept.questionnaire_snapshot)).toEqual([first, second]);
    expect(later?.catalogue_version).toBe(`studio_${v2.revision}`);
    expect(studioLabels(later).map(q => q.label)).toEqual(["Preferred appointment time?", "Any weddings or events coming up?"]);
  });

  it("leaves a studio without saved questions on the base questionnaire", async () => {
    expect(await issue(plain)).toBeNull();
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
