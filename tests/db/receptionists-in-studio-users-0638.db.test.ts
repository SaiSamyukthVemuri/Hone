// 0638: Studio users in Admin counts receptionists too. Synthetic studios only.
import { afterAll, describe, expect, it } from "vitest";
import { migrationText } from "./helpers/admin-migrations";
import { adminQuery, adminTx, asRole, closePool, seedMember, seedStudio } from "./helpers/harness";

afterAll(closePool);
type Run = Parameters<Parameters<typeof adminTx>[0]>[0];
type Row = { id: string; person: string; role: string; studio_id: string; last_used_at: Date | null };
const people = async (studio: string, q: Run = adminQuery as Run) => (await q("select * from public.hone_business_people() where studio_id=$1 order by role, id", [studio])).rows as Row[];

async function withDesk(label: string) {
  const s = await seedStudio(label);
  const [desk, left] = [await seedMember(s, label + "-desk"), await seedMember(s, label + "-left")];
  await adminQuery("delete from public.practitioners where studio_id=$1 and user_id = any($2)", [s.studioId, [desk.userId, left.userId]]);
  await adminQuery("insert into public.studio_receptionists (studio_id, user_id, display_name, active) values ($1,$2,'Synthetic Front Desk',true)", [s.studioId, desk.userId]);
  await adminQuery("insert into public.studio_receptionists (studio_id, user_id, display_name, active, deactivated_at) values ($1,$2,'Synthetic Front Desk',false,now())", [s.studioId, left.userId]);
  return { ...s, desk: desk.userId };
}

describe("0638", () => {
  it("lists the owner and the active receptionist, with the last use and without a name or an address", async () => {
    const s = await withDesk("desk-users");
    await adminQuery("update auth.users set last_sign_in_at='2026-11-05T10:00:00Z' where id=$1", [s.desk]);
    const rows = await people(s.studioId);
    expect(rows.map((r) => [r.role, r.person])).toEqual([["owner", s.userId], ["receptionist", s.desk]]);
    expect(rows[1]!.last_used_at!.toISOString()).toBe("2026-11-05T10:00:00.000Z");
    expect(Object.keys(rows[1]!).sort()).toEqual(["id", "joined_at", "last_used_at", "person", "role", "studio_id"]);
  });

  it("only the server may call it", async () => {
    for (const role of ["anon", "authenticated"] as const) await expect(asRole(role, (q) => q("select * from public.hone_business_people()")), role).rejects.toThrow(/permission denied/);
    await asRole("service_role", (q) => q("select * from public.hone_business_people()"));
  });

  it("goes back to 0630 with receptionists on record, applies again, and refuses a second time", async () => {
    const s = await withDesk("desk-back");
    await adminTx(async (q) => {
      await q(migrationText("rollbacks", "0638"));
      expect((await people(s.studioId, q)).map((r) => r.role)).toEqual(["owner"]);
      await q(migrationText("migrations", "0638"));
      expect((await people(s.studioId, q)).map((r) => r.role)).toEqual(["owner", "receptionist"]);
      await expect(q(migrationText("migrations", "0638"))).rejects.toThrow("0638: public.hone_business_people() is not the text this file expects to find");
      throw new Error("undo");
    }).catch((error: Error) => { if (error.message !== "undo") throw error; });
  });
});
