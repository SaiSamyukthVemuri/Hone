import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, closePool, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { STANDARD_QUESTION_POLICY, standardDefinition, topLevelKeys } from "@/lib/intake/intake-form";

const base = questionnaireForRow(ISSUED_QUESTIONNAIRE).steps;
const personal = () => topLevelKeys(base[0]).map(key => ({ key } as Record<string, unknown>));
const definition = (change: Record<string, unknown> = {}) => ({
  ...standardDefinition(ISSUED_QUESTIONNAIRE.catalogue_version), catalogue_version: `form_${randomUUID()}`, ...change,
});
const hideAddress = () => definition({ questions: { personal: personal().map(i => i.key === "address" ? { ...i, hidden: true } : i) } });

let studio: SeededStudio;
let other: SeededStudio;

async function issue(s: SeededStudio) {
  const { rows } = await adminQuery(
    `insert into public.client_intake_forms (studio_id, client_id) values ($1, $2) returning id, questionnaire_snapshot`,
    [s.studioId, s.clientId],
  );
  return rows[0] as { id: string; questionnaire_snapshot: Record<string, unknown> };
}
const publish = (s: SeededStudio, expected: number, def: unknown, action = "publish", actor = s.practitionerId) =>
  adminQuery(`select public.publish_studio_intake_form($1, $2, $3, $4::jsonb, $5) as version`,
    [s.studioId, actor, expected, JSON.stringify(def), action]).then(r => r.rows[0].version as number);
const keysOf = (snapshot: unknown, step: number) =>
  questionnaireForRow(snapshot).steps.find(s => s.id === step)!.questions.map(q => q.key);

beforeAll(async () => {
  studio = await seedStudio("intake-form-a");
  other = await seedStudio("intake-form-b");
});
afterAll(closePool);

describe("0503 intake form versions", () => {
  it("pins a v3 standard copy into every intake of a studio with no form", async () => {
    const { questionnaire_snapshot: copy } = await issue(other);
    expect(copy).toEqual(standardDefinition(ISSUED_QUESTIONNAIRE.catalogue_version));
    expect(questionnaireForRow(copy).kind).toBe("known");
  });

  it("publishes owner versions with compare-and-set and pins the current one into new intakes only", async () => {
    const before = await issue(studio);
    const v1 = hideAddress();
    expect(await publish(studio, 0, v1)).toBe(1);
    const during = await issue(studio);
    expect(during.questionnaire_snapshot).toEqual(v1);
    expect(keysOf(during.questionnaire_snapshot, 1)).not.toContain("address");
    expect(keysOf(before.questionnaire_snapshot, 1)).toContain("address");

    await expect(publish(studio, 0, definition())).rejects.toThrow(/changed since it was opened/);
    expect(await publish(studio, 1, definition(), "restore_defaults")).toBe(2);
    const after = await issue(studio);
    expect(keysOf(after.questionnaire_snapshot, 1)).toContain("address");

    const { rows: [kept] } = await adminQuery(`select questionnaire_snapshot from public.client_intake_forms where id = $1`, [during.id]);
    expect(kept.questionnaire_snapshot).toEqual(v1);
    const { rows } = await adminQuery(
      `select version_number, action, superseded_at is null as current, created_by from public.studio_intake_form_versions where studio_id = $1 order by 1`,
      [studio.studioId],
    );
    expect(rows).toEqual([
      { version_number: 1, action: "publish", current: false, created_by: studio.practitionerId },
      { version_number: 2, action: "restore_defaults", current: true, created_by: studio.practitionerId },
    ]);
    expect((await issue(other)).questionnaire_snapshot).toEqual(standardDefinition(ISSUED_QUESTIONNAIRE.catalogue_version));
  });

  it("refuses changes to locked questions, other studios' owners and unknown actions", async () => {
    const { rows: [{ max: latest }] } = await adminQuery(
      `select coalesce(max(version_number), 0) as max from public.studio_intake_form_versions where studio_id = $1`, [studio.studioId]);
    const medical = topLevelKeys(base[2]).map(key => key === "medical_conditions" ? { key, label: "Anything?" } : { key });
    await expect(publish(studio, latest, definition({ questions: { medical } }))).rejects.toThrow(/Unsupported intake form/);
    const allergy = topLevelKeys(base[2]).map(key => key === "has_allergies" ? { key, hidden: true } : { key });
    await expect(publish(studio, latest, definition({ questions: { medical: allergy } }))).rejects.toThrow(/Unsupported intake form/);
    const skin = topLevelKeys(base[3]).map(key => key === "fitz_eye_color" ? { key, hidden: true } : { key });
    await expect(publish(studio, latest, definition({ questions: { skin } }))).rejects.toThrow(/Unsupported intake form/);
    await expect(publish(studio, latest, { ...definition(), schema_version: 2 })).rejects.toThrow(/Unsupported intake form/);
    await expect(publish(studio, latest, definition(), "migrated_0468")).rejects.toThrow(/Unsupported intake form action/);
    await expect(publish(studio, latest, definition(), "publish", other.practitionerId)).rejects.toThrow(/active studio owner/);
  });

  it("keeps every version immutable", async () => {
    await expect(adminQuery(`update public.studio_intake_form_versions set definition = '{}'::jsonb where studio_id = $1`, [studio.studioId]))
      .rejects.toThrow(/immutable/);
    await expect(adminQuery(`update public.studio_intake_form_versions set superseded_at = null where studio_id = $1 and version_number = 1`, [studio.studioId]))
      .rejects.toThrow(/immutable/);
    await expect(asRole("service_role", q => q(`delete from public.studio_intake_form_versions where studio_id = $1`, [studio.studioId])))
      .rejects.toThrow(/permission denied/);
    await expect(asRole("service_role", q => q(`insert into public.studio_intake_questions (studio_id, questions) values ($1, '[]'::jsonb)`, [other.studioId])))
      .rejects.toThrow(/permission denied/);
  });

  it("keeps the configuration and the publish command away from browser roles", async () => {
    await expect(userQuery(studio.userId, `select * from public.studio_intake_form_versions`)).rejects.toThrow(/permission denied/);
    await expect(userQuery(studio.userId, `select * from public.intake_standard_question_policy`)).rejects.toThrow(/permission denied/);
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, q => q(`select public.publish_studio_intake_form($1, $2, 0, '{}'::jsonb, 'publish')`, [studio.studioId, studio.practitionerId])))
        .rejects.toThrow(/permission denied/);
    }
    const { rows } = await adminQuery(
      `select has_function_privilege('service_role', 'public.publish_studio_intake_form(uuid,uuid,integer,jsonb,text)', 'execute') as svc,
              has_function_privilege('service_role', 'public.intake_form_changes_allowed(jsonb)', 'execute') as check_fn`);
    expect(rows[0]).toEqual({ svc: true, check_fn: false });
  });

  it("matches the application's question policy", async () => {
    const { rows } = await adminQuery(`select key, changes from public.intake_standard_question_policy order by key collate "C"`);
    const expected = Object.entries(STANDARD_QUESTION_POLICY)
      .map(([key, p]) => ({ key, changes: "changes" in p ? [...p.changes] : [] }))
      .sort((a, b) => (a.key < b.key ? -1 : 1));
    expect(rows).toEqual(expected);
  });
});
