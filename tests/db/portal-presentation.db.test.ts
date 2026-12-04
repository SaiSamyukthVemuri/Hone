import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";
import { defaultPortalPresentation } from "@/lib/portal/presentation";

const draft = defaultPortalPresentation();
const changed = { ...draft, welcomeHeading: "Welcome, {client}." };
const command = "public.edit_studio_portal_presentation(uuid,integer,text,jsonb)";
let studio: SeededStudio;
let other: SeededStudio;
let fresh: SeededStudio;
let member: { userId: string };

function edit(user: string, revision: number, op: string, copy: unknown = null, target = studio) {
  return asUser(user, q => q("select public.edit_studio_portal_presentation($1, $2, $3, $4)", [
    target.studioId, revision, op, copy === null ? null : JSON.stringify(copy),
  ]));
}
function read(user: string, target = studio) {
  return asUser(user, q => q("select revision,draft,published,classic from public.studio_portal_presentations where studio_id=$1", [target.studioId]));
}
beforeAll(async () => {
  studio = await seedStudio("portal-presentation", { verifiedPaymentJurisdiction: false });
  other = await seedStudio("other-portal", { verifiedPaymentJurisdiction: false });
  fresh = await seedStudio("fresh-portal", { verifiedPaymentJurisdiction: false });
  member = await seedMember(studio, "editor-member");
});
afterAll(closePool);

describe("studio portal presentation authority and publication", () => {
  it("blocks anonymous commands, direct owner writes and all service reads of draft copy", async () => {
    const { rows } = await adminQuery(`select
      has_function_privilege('anon', $1, 'execute') as anon_exec,
      has_function_privilege('authenticated', $1, 'execute') as owner_exec,
      has_function_privilege('service_role', $1, 'execute') as service_exec,
      has_column_privilege('service_role','public.studio_portal_presentations','draft','select') as draft,
      has_column_privilege('service_role','public.studio_portal_presentations','published','select') as published,
      has_column_privilege('service_role','public.studio_portal_presentations','classic','select') as classic,
      has_column_privilege('anon','public.studio_portal_presentations','published','select') as anon_read,
      has_column_privilege('anon','public.studio_portal_presentations','classic','select') as anon_classic`, [command]);
    expect(rows[0]).toEqual({
      anon_exec: false, owner_exec: true, service_exec: false, draft: false, published: true, classic: true, anon_read: false, anon_classic: false,
    });
    // The renderer's exact read works as service_role; a draft read is refused.
    await asRole("service_role", q => q("select published, classic from public.studio_portal_presentations where studio_id=$1", [studio.studioId]));
    await expect(asRole("service_role", q => q("select draft from public.studio_portal_presentations"))).rejects.toMatchObject({ code: "42501" });
    for (const directWrite of [
      "insert into public.studio_portal_presentations (studio_id,revision,draft) values ($1,1,'{}')",
      "update public.studio_portal_presentations set published=draft where studio_id=$1",
      "delete from public.studio_portal_presentations where studio_id=$1",
    ]) {
      await expect(asUser(studio.userId, q => q(directWrite, [studio.studioId]))).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("serializes first save, separates publish/draft, refuses stale changes and restores classic without losing draft", async () => {
    expect((await read(studio.userId)).rows).toEqual([]);
    for (const user of [member.userId, other.userId]) {
      await expect(edit(user, 0, "save", draft)).rejects.toMatchObject({ code: "42501" });
    }
    await expect(edit(studio.userId, 0, "save", { ...draft, sections: draft.sections.map(() => draft.sections[0]) }))
      .rejects.toMatchObject({ code: "22023" });
    const sameRevision = await Promise.allSettled([edit(studio.userId, 0, "save", draft), edit(studio.userId, 0, "save", draft)]);
    expect(sameRevision.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(sameRevision.find(result => result.status === "rejected")).toMatchObject({reason: {code: "40001"}});
    expect((await read(studio.userId)).rows[0]).toEqual({ revision: 1, draft, published: null, classic: false });
    await edit(studio.userId, 1, "publish");
    await edit(studio.userId, 2, "save", changed);
    expect((await read(studio.userId)).rows[0]).toEqual({ revision: 3, draft: changed, published: draft, classic: false });
    await expect(edit(studio.userId, 2, "publish")).rejects.toMatchObject({ code: "40001" });
    for (const user of [member.userId, other.userId]) {
      expect((await read(user)).rows).toEqual([]);
      await expect(edit(user, 3, "classic")).rejects.toMatchObject({ code: "42501" });
    }
    await expect(edit(studio.userId, 3, "classic", changed)).rejects.toMatchObject({ code: "22023" });
    await edit(studio.userId, 3, "classic");
    expect((await read(studio.userId)).rows[0]).toEqual({ revision: 4, draft: changed, published: null, classic: true });
    // Saving while classic keeps clients on the classic portal.
    await edit(studio.userId, 4, "save", draft);
    expect((await read(studio.userId)).rows[0]).toEqual({ revision: 5, draft, published: null, classic: true });
    await edit(studio.userId, 5, "publish");
    expect((await read(studio.userId)).rows[0]).toEqual({ revision: 6, draft, published: draft, classic: false });
  });
  it("lets an owner with nothing saved choose classic, storing their validated copy, once", async () => {
    await expect(edit(fresh.userId, 0, "classic", null, fresh)).rejects.toMatchObject({ code: "22023" });
    await expect(edit(fresh.userId, 0, "classic", { ...draft, welcomeHeading: " " }, fresh)).rejects.toMatchObject({ code: "22023" });
    await expect(edit(fresh.userId, 0, "publish", null, fresh)).rejects.toMatchObject({ code: "40001" });
    await expect(edit(member.userId, 0, "classic", draft, fresh)).rejects.toMatchObject({ code: "42501" });
    expect((await read(fresh.userId, fresh)).rows).toEqual([]);
    const race = await Promise.allSettled([edit(fresh.userId, 0, "classic", changed, fresh), edit(fresh.userId, 0, "save", draft, fresh)]);
    expect(race.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(race.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "40001" } });
    const [row] = (await read(fresh.userId, fresh)).rows;
    expect([{ revision: 1, draft: changed, published: null, classic: true }, { revision: 1, draft, published: null, classic: false }]).toContainEqual(row);
  });
  it("refuses a published copy on a classic row", async () => {
    await expect(adminQuery("update public.studio_portal_presentations set classic = true where studio_id = $1", [studio.studioId]))
      .rejects.toMatchObject({ code: "23514" });
  });
  it("0408 backfill: a row with no published copy keeps its clients on the classic portal; a published row does not", async () => {
    const sql = readFileSync("supabase/migrations/0408_portal_redesign_default.sql", "utf8");
    const backfill = sql.match(/^update public\.studio_portal_presentations set classic = true[^;]*;/m)?.[0];
    expect(backfill).toBeTruthy();
    const rollback = new Error("rollback");
    await expect(adminTx(async q => {
      await q("delete from public.studio_portal_presentations where studio_id = any($1)", [[other.studioId, fresh.studioId]]);
      await q(`insert into public.studio_portal_presentations (studio_id, revision, draft, published, classic) values
        ($1, 2, $3, null, false), ($2, 2, $3, $3, false)`, [other.studioId, fresh.studioId, JSON.stringify(draft)]);
      await q(backfill!);
      const { rows } = await q("select studio_id, classic from public.studio_portal_presentations where studio_id = any($1)", [[other.studioId, fresh.studioId]]);
      expect(Object.fromEntries(rows.map(r => [r.studio_id, r.classic]))).toEqual({ [other.studioId]: true, [fresh.studioId]: false });
      throw rollback;
    })).rejects.toBe(rollback);
  });
});
