import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// 0548 (Duet D-1): one portal form submission stores one consent signature. Synthetic studios only.
const studios: string[] = [];
afterAll(async () => {
  for (const id of studios) await adminQuery(`delete from public.studios where id = $1`, [id]).catch(() => undefined);
  await closePool();
});

type Seeded = SeededStudio & { templateId: string; otherClientId: string };

async function seeded(label: string): Promise<Seeded> {
  const s = await seedStudio(label);
  studios.push(s.studioId);
  const templateId = randomUUID();
  const otherClientId = randomUUID();
  await adminQuery(
    `insert into public.consent_form_templates (id, studio_id, title, body, form_type, version, status)
     values ($1, $2, 'Consent', 'Body', 'general', 1, 'active')`,
    [templateId, s.studioId],
  );
  await adminQuery(`insert into public.clients (id, studio_id, name) values ($1, $2, 'Other Synthetic Client')`, [otherClientId, s.studioId]);
  return { ...s, templateId, otherClientId };
}

function insertSignature(s: Seeded, submissionId: string | null, clientId = s.clientId) {
  return asRole("service_role", (u) =>
    u(
      `insert into public.client_consent_signatures
         (studio_id, client_id, template_id, template_title_snapshot, template_body_snapshot,
          template_version, template_hash, signature_name, response, submission_id)
       values ($1, $2, $3, 'Consent', 'Body', 1, repeat('a', 64), 'Synthetic Client', 'accepted', $4)
       returning id`,
      [s.studioId, clientId, s.templateId, submissionId],
    ),
  );
}

const count = async (s: Seeded) =>
  (await adminQuery(`select count(*)::int n from public.client_consent_signatures where studio_id = $1`, [s.studioId])).rows[0].n as number;

describe("0548 schema", () => {
  it("adds a nullable uuid column and a partial unique index on (studio_id, client_id, submission_id)", async () => {
    const [col] = (
      await adminQuery(
        `select data_type, is_nullable, column_default from information_schema.columns
          where table_schema = 'public' and table_name = 'client_consent_signatures' and column_name = 'submission_id'`,
      )
    ).rows;
    expect(col).toEqual({ data_type: "uuid", is_nullable: "YES", column_default: null });
    const [idx] = (
      await adminQuery(`select indexdef from pg_indexes where schemaname = 'public' and indexname = 'client_consent_signatures_submission_uniq'`)
    ).rows;
    expect(idx.indexdef).toMatch(/CREATE UNIQUE INDEX .* \(studio_id, client_id, submission_id\) WHERE \(submission_id IS NOT NULL\)/);
  });
});

describe("0548 one submission, one signature", () => {
  it("a second insert with the same submission id for the same client is refused with 23505 and stores nothing", async () => {
    const s = await seeded("d1-dup");
    const id = randomUUID();
    await insertSignature(s, id);
    await expect(insertSignature(s, id)).rejects.toMatchObject({ code: "23505" });
    expect(await count(s)).toBe(1);
  });

  it("a new submission id (renewal or re-authorization) stores a new signature", async () => {
    const s = await seeded("d1-renew");
    await insertSignature(s, randomUUID());
    await insertSignature(s, randomUUID());
    expect(await count(s)).toBe(2);
  });

  it("the same submission id for another client is that client's own signature", async () => {
    const s = await seeded("d1-other-client");
    const id = randomUUID();
    await insertSignature(s, id);
    await insertSignature(s, id, s.otherClientId);
    expect(await count(s)).toBe(2);
  });

  it("signatures without a submission id are unconstrained, as before 0548", async () => {
    const s = await seeded("d1-null");
    await insertSignature(s, null);
    await insertSignature(s, null);
    expect(await count(s)).toBe(2);
  });

  it("the 0440 guard still refuses setting a submission id on an existing signature", async () => {
    const s = await seeded("d1-immutable");
    const { rows } = await insertSignature(s, null);
    await expect(
      asRole("service_role", (u) => u(`update public.client_consent_signatures set submission_id = $2 where id = $1`, [rows[0].id, randomUUID()])),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
