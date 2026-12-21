import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

const SENIOR = "dectro-apilus:senior-3g";
let A: SeededStudio;
let B: SeededStudio;
let n = 0;

async function unit(studio: SeededStudio, opts: { unspecified?: boolean } = {}): Promise<string> {
  n += 1;
  const r = await adminQuery(
    `insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name, is_unspecified)
     values ($1, $2, 1, $3, $4) returning id`,
    [studio.studioId, opts.unspecified ? "dectro-apilus:xcell-pur" : SENIOR, opts.unspecified ? "Machine not specified" : `Room ${n}`, opts.unspecified === true],
  );
  return r.rows[0].id as string;
}
const set = async (userId: string, studioId: string, machineId: string) =>
  (await asUser(userId, (q) => q("select public.set_studio_default_machine($1, $2) as r", [studioId, machineId]))).rows[0].r as string;
const clear = async (userId: string, studioId: string) =>
  (await asUser(userId, (q) => q("select public.clear_studio_default_machine($1) as r", [studioId]))).rows[0].r as string;
const read = async (userId: string) =>
  (await asUser(userId, (q) => q("select studio_id, studio_machine_id from public.get_studio_default_machine()"))).rows as { studio_id: string; studio_machine_id: string }[];
const stored = async (studioId: string) =>
  ((await adminQuery("select studio_machine_id from public.studio_default_machine where studio_id = $1", [studioId])).rows[0]?.studio_machine_id as string | undefined) ?? null;

beforeAll(async () => {
  A = await seedStudio("dflt-a");
  B = await seedStudio("dflt-b");
});
afterAll(async () => {
  await closePool();
});

describe("0520 the studio's default physical machine", () => {
  it("the owner sets one of two units of the same model, and that exact unit is read back", async () => {
    const u1 = await unit(A);
    const u2 = await unit(A);
    expect(await set(A.userId, A.studioId, u2)).toBe("changed");
    expect(await set(A.userId, A.studioId, u2)).toBe("unchanged");
    expect(await read(A.userId)).toEqual([{ studio_id: A.studioId, studio_machine_id: u2 }]);
    expect(await set(A.userId, A.studioId, u1)).toBe("changed");
    expect(await stored(A.studioId)).toBe(u1);
  });

  it("a practitioner reads it but cannot set or clear it; another studio's owner sees nothing", async () => {
    const u = await unit(A);
    expect(await set(A.userId, A.studioId, u)).toBe("changed");
    const member = await seedMember(A, "dflt-member");
    expect(await read(member.userId)).toEqual([{ studio_id: A.studioId, studio_machine_id: u }]);
    expect(await set(member.userId, A.studioId, u)).toBe("not_found");
    expect(await clear(member.userId, A.studioId)).toBe("not_found");
    expect(await read(B.userId)).toEqual([]);
    expect(await set(B.userId, A.studioId, u)).toBe("not_found");
    expect(await stored(A.studioId)).toBe(u);
  });

  it("refuses another studio's unit, a retired unit and the placeholder", async () => {
    const theirs = await unit(B);
    expect(await set(A.userId, A.studioId, theirs)).toBe("not_found");
    const retired = await unit(A);
    await asUser(A.userId, (q) => q("select public.retire_studio_machine($1)", [retired]));
    expect(await set(A.userId, A.studioId, retired)).toBe("not_found");
    const placeholder = await unit(A, { unspecified: true });
    expect(await set(A.userId, A.studioId, placeholder)).toBe("not_found");
    await expect(adminQuery("insert into public.studio_default_machine (studio_id, studio_machine_id) values ($1, $2) on conflict (studio_id) do update set studio_machine_id = excluded.studio_machine_id", [A.studioId, theirs]))
      .rejects.toThrow(/studio_default_machine_unit_fkey/);
  });

  it("retiring the default unit clears it, and retiring another unit does not", async () => {
    const keep = await unit(A);
    const other = await unit(A);
    expect(await set(A.userId, A.studioId, keep)).toBe("changed");
    await asUser(A.userId, (q) => q("select public.retire_studio_machine($1)", [other]));
    expect(await stored(A.studioId)).toBe(keep);
    await asUser(A.userId, (q) => q("select public.retire_studio_machine($1)", [keep]));
    expect(await stored(A.studioId)).toBeNull();
    expect(await read(A.userId)).toEqual([]);
  });

  it("clear removes it; signed-out, anon and service_role cannot call the commands; nobody reads the table directly", async () => {
    const u = await unit(A);
    expect(await set(A.userId, A.studioId, u)).toBe("changed");
    expect(await clear(A.userId, A.studioId)).toBe("changed");
    expect(await clear(A.userId, A.studioId)).toBe("unchanged");
    for (const role of ["anon", "service_role"] as const) {
      await expect(asRole(role, (q) => q("select public.set_studio_default_machine($1, $2)", [A.studioId, u]))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q("select public.get_studio_default_machine()"))).rejects.toThrow(/permission denied/);
    }
    await expect(asRole("authenticated", (q) => q("select public.set_studio_default_machine($1, $2) as r", [A.studioId, u])).then((r) => r.rows[0].r)).resolves.toBe("not_found");
    await expect(asUser(A.userId, (q) => q("select * from public.studio_default_machine"))).rejects.toThrow(/permission denied/);
    await expect(asUser(A.userId, (q) => q("select public.studio_machines_clear_default_on_retire()"))).rejects.toThrow();
  });

  it("does not touch the 0435 model default or the practitioner's own default", async () => {
    const u = await unit(A);
    const before = (await adminQuery("select model_id from public.studio_machine_default where studio_id = $1", [A.studioId])).rows;
    await adminQuery("update public.practitioners set default_machine_id = $1 where id = $2", [u, A.practitionerId]);
    expect(await set(A.userId, A.studioId, u)).toBe("changed");
    expect((await adminQuery("select model_id from public.studio_machine_default where studio_id = $1", [A.studioId])).rows).toEqual(before);
    expect((await adminQuery("select default_machine_id from public.practitioners where id = $1", [A.practitionerId])).rows[0].default_machine_id).toBe(u);
  });
});
