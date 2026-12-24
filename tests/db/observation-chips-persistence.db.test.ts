import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, closePool, seedSession, seedStudio } from "./helpers/harness";

// 0542 records who corrected an audited clinical field, so a fixture edit runs as a studio practitioner.
const editAs = (userId: string, text: string, params: unknown[]) =>
  adminTx(async (q) => {
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    return q(text, params);
  });
afterAll(async () => {
  await closePool();
});
async function insertEntry(
  studioId: string,
  sessionId: string,
  blockId: string,
  opts: { chipsJson?: string; comments?: string | null } = {},
): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.electrolysis_entries (id, session_id, block_id, area, areas, comments, observation_chips)
     values ($1,$2,$3,'Chin',array['Chin']::text[],$4, coalesce($5::jsonb, '[]'::jsonb))`,
    [id, sessionId, blockId, opts.comments ?? null, opts.chipsJson ?? null],
  );
  return id;
}
describe("observation_chips column persistence", () => {
  it("an updated entry can gain chips without touching comments", async () => {
    const studio = await seedStudio("chipsUpdate");
    const { sessionId, blockId } = await seedSession(studio);
    const id = await insertEntry(studio.studioId, sessionId, blockId, { comments: "existing note" });
    await editAs(
      studio.userId,
      "update public.electrolysis_entries set observation_chips = $1::jsonb where id=$2",
      [JSON.stringify(["Coarse hair"]), id],
    );
    const r = await adminQuery("select observation_chips, comments from public.electrolysis_entries where id=$1", [id]);
    expect(r.rows[0].observation_chips).toEqual(["Coarse hair"]);
    expect(r.rows[0].comments).toBe("existing note");
  });
});
