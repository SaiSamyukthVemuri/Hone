import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, asUser, closePool, seedStudio } from "./helpers/harness";

afterAll(closePool);

it("[seeds 6901–6906] interrupted history rolls back and concurrent owner sessions recover one complete batch", async () => {
  const { studioId, userId, practitionerId } = await seedStudio("atomic-import");
  const batch = randomUUID();
  const client = randomUUID();
  const run = (date: string, digest = "a", user = userId) => asUser(user, async query => (
    await query("select public.commit_quick_import_once($1,$2,$3,repeat($4,64),'other',1,0,$5,$6) receipt", [
      studioId, practitionerId, batch, digest,
      JSON.stringify([{ position: 0, id: client, name: "Synthetic" }]),
      JSON.stringify([{ client_id: client, source_type: "other", occurred_on: date, imported_note: "Test" }]),
    ])
  ).rows[0].receipt);
  const state = async () => (await adminQuery(`select
    (select count(*)::int from public.clients where id=$1) clients,
    (select count(*)::int from public.imported_treatment_memories where client_id=$1 and import_batch_id=$2) memories,
    (select count(*)::int from public.import_batches where id=$2) batches,
    (select count(*)::int from public.import_batches where id=$2 and completed_at is null) incomplete`,
  [client, batch])).rows[0];

  await expect(run("2024-04-31")).rejects.toMatchObject({ code: "22008" });
  expect(await state()).toEqual({ clients: 0, memories: 0, batches: 0, incomplete: 0 });
  const result = await Promise.all([run("2024-04-30"), run("2024-04-30")]);
  const receipt = { positions: [0], warnings: 0, memories: 1 };
  expect(result).toEqual([receipt, receipt]);
  await expect(run("2024-04-29", "b")).rejects.toMatchObject({ code: "HN409" });
  const other = await seedStudio("other-import");
  await expect(run("2024-04-30", "a", other.userId)).rejects.toMatchObject({ code: "42501" });
  expect(await state()).toEqual({ clients: 1, memories: 1, batches: 1, incomplete: 0 });
});
