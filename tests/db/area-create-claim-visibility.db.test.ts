import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  adminQuery,
  asRole,
  asUser,
  closePool,
  seedMember,
  seedSession,
  seedStudio,
} from "./helpers/harness";
afterAll(async () => {
  await closePool();
});
async function seedClaim(
  studioId: string,
  sessionId: string,
  blockId: string,
  key: string,
) {
  const id = randomUUID();
  await adminQuery(
    `insert into public.treatment_area_create_claims
       (id, studio_id, session_id, idempotency_key, payload_digest, block_id)
     values ($1, $2, $3, $4, $5, $6)`,
    [id, studioId, sessionId, key, "0".repeat(32), blockId],
  );
  return id;
}
async function lookupAs(userId: string, sessionId: string, key: string) {
  return asUser(userId, async (query) => {
    const r = await query(
      `select block_id from public.treatment_area_create_claims
        where session_id = $1 and idempotency_key = $2`,
      [sessionId, key],
    );
    return r.rows as Array<{ block_id: string }>;
  });
}
describe("a create claim is visible only inside its own studio", () => {
  it("the studio's own member sees the claim, and another studio's sees NOTHING", async () => {
    const a = await seedStudio("claim-a");
    const b = await seedStudio("claim-b");
    const sessionA = await seedSession(a);
    const KEY = randomUUID();
    await seedClaim(a.studioId, sessionA.sessionId, sessionA.blockId, KEY);
    const own = await lookupAs(a.userId, sessionA.sessionId, KEY);
    expect(own, "the studio's own owner could not see its claim").toHaveLength(1);
    expect(own[0]!.block_id).toBe(sessionA.blockId);
    const member = await seedMember(a, "claim-a-member");
    const asMember = await lookupAs(member.userId, sessionA.sessionId, KEY);
    expect(asMember, "a member of the owning studio could not see it").toHaveLength(1);
    const foreign = await lookupAs(b.userId, sessionA.sessionId, KEY);
    expect(
      foreign,
      "ANOTHER STUDIO SAW THIS CLAIM — the lookup is a cross-studio oracle",
    ).toHaveLength(0);
  });
  it("CONTROL: that studio CAN see its own claim, so the denial is scoping and not blindness", async () => {
    const b = await seedStudio("claim-b-own");
    const sessionB = await seedSession(b);
    const KEY = randomUUID();
    await seedClaim(b.studioId, sessionB.sessionId, sessionB.blockId, KEY);
    const own = await lookupAs(b.userId, sessionB.sessionId, KEY);
    expect(own).toHaveLength(1);
  });
  it("an absent key reads as NO ROWS, not as an error", async () => {
    const a = await seedStudio("claim-absent");
    const sessionA = await seedSession(a);
    const rows = await lookupAs(a.userId, sessionA.sessionId, randomUUID());
    expect(rows).toHaveLength(0);
  });
  it("anon sees nothing at all", async () => {
    const a = await seedStudio("claim-anon");
    const sessionA = await seedSession(a);
    const KEY = randomUUID();
    await seedClaim(a.studioId, sessionA.sessionId, sessionA.blockId, KEY);
    const rows = await asRole("anon", async (query) => {
      const r = await query(
        `select block_id from public.treatment_area_create_claims
          where session_id = $1 and idempotency_key = $2`,
        [sessionA.sessionId, KEY],
      );
      return r.rows;
    }).catch(() => "refused" as const);
    if (rows !== "refused") expect(rows).toHaveLength(0);
  });
  it("and the READ grant did not widen WRITES — direct DML stays refused", async () => {
    // Security: a caller must not forge a claim and have a later reload answered with another studio's area.
    const a = await seedStudio("claim-dml");
    const sessionA = await seedSession(a);
    const KEY = randomUUID();
    await seedClaim(a.studioId, sessionA.sessionId, sessionA.blockId, KEY);
    for (const [label, sql, params] of [
      [
        "insert",
        `insert into public.treatment_area_create_claims
           (studio_id, session_id, idempotency_key, payload_digest, block_id)
         values ($1, $2, $3, $4, $5)`,
        [a.studioId, sessionA.sessionId, randomUUID(), "0".repeat(32), sessionA.blockId],
      ],
      [
        "update",
        `update public.treatment_area_create_claims set block_id = $1
          where session_id = $2`,
        [sessionA.blockId, sessionA.sessionId],
      ],
      [
        "delete",
        `delete from public.treatment_area_create_claims where session_id = $1`,
        [sessionA.sessionId],
      ],
    ] as Array<[string, string, unknown[]]>) {
      const outcome = await asUser(a.userId, (query) =>
        query(sql, params).then(
          () => "allowed" as const,
          () => "refused" as const,
        ),
      );
      expect(outcome, `${label} on a create claim was ALLOWED`).toBe("refused");
    }
  });
});
