import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, retireOpenIntakes, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";

// 0468: an intake issued after the owner saves questions pins them into its own snapshot; earlier
// and unconfigured intakes keep the base questionnaire (NULL snapshot).
const question = () => ({ key: `studio_${randomUUID()}`, label: "Anything else we should know?", type: "long_text", required: false });

let configured: SeededStudio;
let plain: SeededStudio;

async function issue(studio: SeededStudio) {
  await retireOpenIntakes(studio.studioId, studio.clientId);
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
