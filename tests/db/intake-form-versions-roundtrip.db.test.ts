import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio } from "./helpers/harness";
import { ISSUED_QUESTIONNAIRE } from "@/lib/intake/questionnaire";
import { standardDefinition } from "@/lib/intake/intake-form";

// Replays 0503 down and up, clearing every owner-published version first. Run it on an owned stack or a CI database only.
const UP = readFileSync("supabase/migrations/0503_intake_form_versions.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0503_intake_form_versions.down.sql", "utf8");
const BASE = ISSUED_QUESTIONNAIRE.catalogue_version;

afterAll(closePool);

describe("0503 rollback and 0468 backfill", () => {
  it("refuses to roll back over an owner-published version", async () => {
    const s = await seedStudio("intake-roundtrip-published");
    await adminQuery(`select public.publish_studio_intake_form($1, $2, 0, $3::jsonb, 'publish')`,
      [s.studioId, s.practitionerId, JSON.stringify({ ...standardDefinition(BASE), catalogue_version: `form_${randomUUID()}` })]);
    await expect(adminQuery(DOWN)).rejects.toThrow(/down refused/);
    await adminQuery(`delete from public.studio_intake_form_versions where studio_id = $1`, [s.studioId]);
  });

  it("rolls back to 0468, then carries 0468 configurations forward as version 1", async () => {
    // Other suites publish versions and pilot the rollout on the same database; clear them so the down file may run.
    await adminQuery(`delete from public.studio_intake_form_versions where action <> 'migrated_0468'`);
    await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'intake_customization'`);
    await adminQuery(`update public.platform_rollouts set mode = 'off' where key = 'intake_customization'`);
    await adminQuery(DOWN);
    expect((await adminQuery(`select to_regclass('public.studio_intake_form_versions') as t`)).rows[0].t).toBeNull();

    const configured = await seedStudio("intake-roundtrip-0468");
    const plain = await seedStudio("intake-roundtrip-plain");
    const questions = [{ key: `studio_${randomUUID()}`, label: "Parking needed?", type: "yes_no", required: false }];
    expect((await adminQuery(`select has_table_privilege('service_role', 'public.studio_intake_questions', 'insert') as ok`)).rows[0].ok).toBe(true);
    await adminQuery(`insert into public.studio_intake_questions (studio_id, questions) values ($1, $2::jsonb)`,
      [configured.studioId, JSON.stringify(questions)]);
    const issue = (s: { studioId: string; clientId: string }) => adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id) values ($1, $2) returning questionnaire_snapshot`,
      [s.studioId, s.clientId]).then(r => r.rows[0].questionnaire_snapshot);
    const beforeUp = await issue(configured);
    expect(beforeUp).toMatchObject({ schema_version: 2, studio_questions: questions });
    expect(await issue(plain)).toBeNull();

    await adminQuery(UP);
    const { rows } = await adminQuery(
      `select version_number, action, definition from public.studio_intake_form_versions where studio_id = $1`, [configured.studioId]);
    expect(rows).toEqual([{ version_number: 1, action: "migrated_0468", definition: beforeUp }]);
    expect(await issue(configured)).toEqual(beforeUp);
    expect(await issue(plain)).toEqual(standardDefinition(BASE));
    await expect(asRole("service_role", q => q(`update public.studio_intake_questions set questions = '[]'::jsonb where studio_id = $1`, [configured.studioId])))
      .rejects.toThrow(/permission denied/);
    const { rows: [rollout] } = await adminQuery(`select mode from public.platform_rollouts where key = 'intake_customization'`);
    expect(rollout.mode).toBe("off");
  });
});
