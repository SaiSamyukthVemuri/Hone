import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminQuery,
  asUser,
  closePool,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";
// Security: two or more memberships is reachable, and RLS must still isolate studios the user does not belong to.
let a: SeededStudio;
let b: SeededStudio;
let c: SeededStudio;
beforeAll(async () => {
  a = await seedStudio("msa");
  b = await seedStudio("msb");
  c = await seedStudio("msc");
  await adminQuery(
    `insert into public.practitioners
       (id, studio_id, user_id, display_name, email, role, active)
     values (gen_random_uuid(), $1, $2, 'A in B', $3, 'practitioner', true)`,
    [b.studioId, a.userId, `a-in-b-${a.userId.slice(0, 8)}@harness.local`],
  );
});
afterAll(async () => {
  await closePool();
});
describe("2+ active memberships is a reachable state", () => {
  it("user a has two active practitioner rows across two studios", async () => {
    const { rows } = await adminQuery(
      `select count(*)::int as n from public.practitioners
       where user_id = $1 and active = true`,
      [a.userId],
    );
    expect(rows[0].n).toBe(2);
  });
});
describe("RLS is unchanged (no weakening)", () => {
  it("the user can still see their OWN memberships in both studios", async () => {
    const res = await asUser(a.userId, (q) =>
      q(
        `select studio_id from public.practitioners
         where user_id = $1 and active = true order by studio_id`,
        [a.userId],
      ),
    );
    const studioIds = res.rows.map((r) => r.studio_id as string).sort();
    expect(res.rowCount).toBe(2);
    expect(studioIds).toEqual([a.studioId, b.studioId].sort());
  });
  it("the user still CANNOT see practitioners in a studio they don't belong to", async () => {
    const res = await asUser(a.userId, (q) =>
      q(`select id from public.practitioners where studio_id = $1`, [
        c.studioId,
      ]),
    );
    expect(res.rowCount).toBe(0);
  });
});
describe("switch-action membership verification (RLS-enforced)", () => {
  async function verifySwitch(userId: string, studioId: string) {
    return asUser(userId, (q) =>
      q(
        `select id from public.practitioners
         where user_id = $1 and studio_id = $2 and active = true`,
        [userId, studioId],
      ),
    );
  }
  it("allows switching to a studio the user is an active member of", async () => {
    const res = await verifySwitch(a.userId, b.studioId);
    expect(res.rowCount).toBe(1);
  });
  it("REJECTS switching to a studio the user is not a member of (0 rows -> no cookie)", async () => {
    const res = await verifySwitch(a.userId, c.studioId);
    expect(res.rowCount).toBe(0);
  });
});
