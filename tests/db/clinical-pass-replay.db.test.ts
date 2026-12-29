import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { adminQuery, asUser, closePool, seedSession, seedStudio, userQuery } from "./helpers/harness";
import { pairBarrier } from "../helpers/replay";

afterAll(closePool);

it("clinical-01/02 concurrent pass inserts, committed retry, key conflict and a new intent", async () => {
  const studio = await seedStudio("pass-replay");
  const { sessionId, blockId } = await seedSession(studio);
  const nonce = randomUUID();
  const laser = `select public.create_laser_entry($1,$2,'chin',1,$3::jsonb,$4) as entry_id`;
  const electrolysis = `select * from public.add_electrolysis_pass(
    $1,$2,$5,$3::jsonb,'jaw',array['jaw'],null,null,'thermo',null,null,1,null,$4,'[]'::jsonb,
    null,null,null,null,null,null,null,null,null,null,null)`;
  for (const sql of [laser, electrolysis]) {
    const params = (key = nonce, notes = "sample") => [
      sessionId, studio.clientId, JSON.stringify({ _submission_id: key }), notes,
      ...(sql === laser ? [] : [blockId]),
    ];
    const ready = pairBarrier();
    const save = () => asUser(studio.userId, async query => {
      await ready();
      return (await query(sql, params())).rows[0].entry_id;
    });
    const [winner, retry] = await Promise.all([save(), save()]);
    expect(winner).toBeTruthy();
    expect(retry).toBe(winner);
    expect((await userQuery(studio.userId, sql, params())).rows[0].entry_id).toBe(winner);
    await expect(userQuery(studio.userId, sql, params(nonce, "other"))).rejects.toMatchObject({ code: "HN409" });
    const other = randomUUID();
    await expect(asUser(studio.userId, async query => {
      await query(sql, params(other));
      throw new Error("simulate interrupted transaction");
    })).rejects.toThrow("simulate interrupted transaction");
    const again = await userQuery(studio.userId, sql, params(other));
    expect(again.rows[0].entry_id).not.toBe(winner);
  }
  const { rows } = await adminQuery(`select
    (select count(*)::int from public.laser_entries where session_id=$1) lasers,
    (select count(*)::int from public.laser_entries where session_id=$1 and equipment_params is not null) metadata,
    (select count(*)::int from public.electrolysis_entries where session_id=$1 and block_id=$2) passes,
    (select count(*)::int from public.clinical_pass_receipts where studio_id=$3) receipts`,
  [sessionId, blockId, studio.studioId]);
  expect(rows[0]).toEqual({ lasers: 2, metadata: 0, passes: 2, receipts: 4 });
});
