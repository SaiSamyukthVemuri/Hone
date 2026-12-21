import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

let a: SeededStudio;
let b: SeededStudio;
let memberOfA: { userId: string };
const deskOfA = randomUUID();

const switchOf = async (studioId: string) =>
  (await adminQuery(`select public_practitioner_choice_enabled as on from public.studios where id = $1`, [studioId])).rows[0]?.on;
const setAsUser = (userId: string, studioId: string, on: boolean) =>
  asUser(userId, (q) =>
    q(`update public.studios set public_practitioner_choice_enabled = $2 where id = $1`, [studioId, on]),
  );

beforeAll(async () => {
  a = await seedStudio("choice-owner-a");
  b = await seedStudio("choice-owner-b");
  memberOfA = await seedMember(a, "choice-member-a");
  await adminQuery("insert into auth.users (id,email) values ($1,$2)", [deskOfA, `${deskOfA}@harness.local`]);
  await adminQuery(
    "insert into public.studio_receptionists (studio_id,user_id,display_name,active) values ($1,$2,'Front desk',true)",
    [a.studioId, deskOfA],
  );
});
afterAll(closePool);

describe("studios.public_practitioner_choice_enabled is written only by the studio's owner", () => {
  it("defaults off", async () => {
    expect(await switchOf(a.studioId)).toBe(false);
  });

  it("the owner turns it on and off for their own studio", async () => {
    expect((await setAsUser(a.userId, a.studioId, true)).rowCount).toBe(1);
    expect(await switchOf(a.studioId)).toBe(true);
    expect((await setAsUser(a.userId, a.studioId, false)).rowCount).toBe(1);
    expect(await switchOf(a.studioId)).toBe(false);
  });

  it("an owner cannot change another studio", async () => {
    expect((await setAsUser(a.userId, b.studioId, true)).rowCount).toBe(0);
    expect(await switchOf(b.studioId)).toBe(false);
  });

  it("a practitioner who is not the owner cannot change their own studio", async () => {
    expect((await setAsUser(memberOfA.userId, a.studioId, true)).rowCount).toBe(0);
    expect(await switchOf(a.studioId)).toBe(false);
  });

  it("a receptionist cannot change their studio's switch", async () => {
    const result = await setAsUser(deskOfA, a.studioId, true).then((r) => r.rowCount, (e: { code?: string }) => e.code);
    expect([0, "42501"]).toContain(result);
    expect(await switchOf(a.studioId)).toBe(false);
  });

  it("an anonymous caller cannot change it", async () => {
    const result = await asRole("anon", (q) =>
      q(`update public.studios set public_practitioner_choice_enabled = true where id = $1`, [a.studioId]).then(
        (r) => r.rowCount,
        (e: { code?: string }) => e.code,
      ),
    );
    expect([0, "42501"]).toContain(result);
    expect(await switchOf(a.studioId)).toBe(false);
  });
});
