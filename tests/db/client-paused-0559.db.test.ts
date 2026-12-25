import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

// 0559. Pause writes through the existing clients update policy, the same path archive uses. A member pauses and
// resumes their own studio's client; another studio's member changes nothing; the actor must belong to the client's
// studio; and archiving a paused client keeps the pause so a restore returns it to Paused.

let A: SeededStudio;
let B: SeededStudio;

beforeAll(async () => {
  A = await seedStudio("paused-a");
  B = await seedStudio("paused-b");
});

afterAll(async () => {
  await closePool();
});

async function state(clientId: string) {
  return (await adminQuery(`select paused_at, paused_by, archived_at from public.clients where id = $1`, [clientId])).rows[0] as {
    paused_at: string | null;
    paused_by: string | null;
    archived_at: string | null;
  };
}

describe("0559 client Paused status", () => {
  it("a member pauses and resumes their own studio's client through the clients policy", async () => {
    const paused = await asUser(A.userId, async (q) =>
      (await q(`update public.clients set paused_at = now(), paused_by = $2 where id = $1 and paused_at is null and archived_at is null returning id`, [A.clientId, A.practitionerId])).rows,
    );
    expect(paused).toHaveLength(1);
    const s = await state(A.clientId);
    expect(s.paused_at).not.toBeNull();
    expect(s.paused_by).toBe(A.practitionerId);

    const resumed = await asUser(A.userId, async (q) =>
      (await q(`update public.clients set paused_at = null, paused_by = null where id = $1 and paused_at is not null returning id`, [A.clientId])).rows,
    );
    expect(resumed).toHaveLength(1);
    expect(await state(A.clientId)).toMatchObject({ paused_at: null, paused_by: null });
  });

  it("another studio's member cannot pause the client", async () => {
    const rows = await asUser(B.userId, async (q) =>
      (await q(`update public.clients set paused_at = now(), paused_by = $2 where id = $1 returning id`, [A.clientId, B.practitionerId])).rows,
    );
    expect(rows).toEqual([]);
    expect((await state(A.clientId)).paused_at).toBeNull();
  });

  it("the pausing practitioner must belong to the client's studio", async () => {
    await expect(
      adminQuery(`update public.clients set paused_at = now(), paused_by = $2 where id = $1`, [A.clientId, B.practitionerId]),
    ).rejects.toThrow(/clients_paused_by_same_studio_fk/);
  });

  it("paused_by needs paused_at", async () => {
    await expect(
      adminQuery(`update public.clients set paused_at = null, paused_by = $2 where id = $1`, [A.clientId, A.practitionerId]),
    ).rejects.toThrow(/clients_paused_by_needs_paused_at/);
  });

  it("archiving a paused client keeps the pause, so a restore returns it to Paused", async () => {
    await adminQuery(`update public.clients set paused_at = now(), paused_by = $2 where id = $1`, [A.clientId, A.practitionerId]);
    await adminQuery(`update public.clients set archived_at = now(), archived_by = $2 where id = $1`, [A.clientId, A.practitionerId]);
    expect((await state(A.clientId)).paused_at).not.toBeNull();
    await adminQuery(`update public.clients set archived_at = null, archived_by = null where id = $1`, [A.clientId]);
    const s = await state(A.clientId);
    expect(s.archived_at).toBeNull();
    expect(s.paused_at).not.toBeNull();
  });
});
