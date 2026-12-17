import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

let studio: SeededStudio;
let other: SeededStudio;
let member: { userId: string; practitionerId: string };

const KEY = "appointment_reminder";
const CONTENT = { subject: [{ type: "text", value: "Reminder" }], sections: [], footer: { contact: true } };

const branding = (user: string, rev: number, studioId = studio.studioId, logo: string | null = null) =>
  asUser(user, (q) => q(`select * from public.save_studio_email_branding($1,$2,$3,$4)`, [studioId, rev, { designKey: "minimal" }, logo]));
const draft = (user: string, expected: number, studioId = studio.studioId) =>
  asUser(user, (q) => q(`select * from public.save_email_template_draft($1,$2,$3,$4,null)`, [studioId, KEY, expected, CONTENT]));
const publish = (draftVersion: number, publishedVersion: number) =>
  asUser(studio.userId, (q) => q(`select * from public.publish_email_template_draft($1,$2,$3,$4)`, [studio.studioId, KEY, draftVersion, publishedVersion]));
const versions = async (studioId = studio.studioId) =>
  (await adminQuery(`select version, state, source from public.studio_email_template_versions where studio_id=$1 and template_key=$2 order by version`, [studioId, KEY])).rows;

beforeAll(async () => {
  studio = await seedStudio("email-templates");
  other = await seedStudio("email-templates-other");
  member = await seedMember(studio, "email-templates-member");
});
afterAll(async () => {
  for (const s of [studio, other]) if (s) await adminQuery(`delete from public.studios where id=$1`, [s.studioId]);
  await closePool();
});

describe("0506 studio email branding and templates", () => {
  it("leaves every studio on today's emails: nothing activated, nothing saved", async () => {
    const r = await adminQuery(`select email_templates_activated_at from public.studios where id=$1`, [studio.studioId]);
    expect(r.rows[0].email_templates_activated_at).toBeNull();
    expect(await versions()).toEqual([]);
  });

  it("only the studio's own owner can write; a practitioner or another studio's owner is refused", async () => {
    await expect(branding(member.userId, 0)).rejects.toMatchObject({ code: "42501" });
    await expect(branding(other.userId, 0)).rejects.toMatchObject({ code: "42501" });
    await expect(draft(member.userId, 0)).rejects.toMatchObject({ code: "42501" });
    await expect(draft(other.userId, 0)).rejects.toMatchObject({ code: "42501" });
    expect(await versions()).toEqual([]);
  });

  it("branding saves with compare-and-set and a logo path only under the studio's own prefix", async () => {
    const first = await branding(studio.userId, 0);
    expect(first.rows[0].revision).toBe("1");
    await expect(branding(studio.userId, 0)).rejects.toMatchObject({ code: "40001" });
    await expect(branding(studio.userId, 1, studio.studioId, `studio/${other.studioId}/abcdefghijklmnop.png`)).rejects.toMatchObject({ code: "23514" });
    await expect(branding(studio.userId, 1, studio.studioId, "../../etc/passwd")).rejects.toMatchObject({ code: "23514" });
    const second = await branding(studio.userId, 1, studio.studioId, `studio/${studio.studioId}/abcdefghijklmnop.png`);
    expect(second.rows[0].revision).toBe("2");
  });

  it("one draft, one published version; publish, restore and revert keep history", async () => {
    await draft(studio.userId, 0);
    await expect(draft(studio.userId, 0)).rejects.toMatchObject({ code: "40001" });
    await draft(studio.userId, 1);
    await expect(publish(1, 1)).rejects.toMatchObject({ code: "40001" });
    await publish(1, 0);
    await draft(studio.userId, 0);
    await publish(2, 1);
    expect(await versions()).toEqual([
      { version: 1, state: "superseded", source: "edit" },
      { version: 2, state: "published", source: "edit" },
    ]);
    await asUser(studio.userId, (q) => q(`select public.restore_email_template_default($1,$2,2)`, [studio.studioId, KEY]));
    const v1 = (await adminQuery(`select id from public.studio_email_template_versions where studio_id=$1 and version=1`, [studio.studioId])).rows[0].id;
    await asUser(studio.userId, (q) => q(`select public.revert_email_template($1,$2,$3,3)`, [studio.studioId, KEY, v1]));
    expect(await versions()).toEqual([
      { version: 1, state: "superseded", source: "edit" },
      { version: 2, state: "superseded", source: "edit" },
      { version: 3, state: "superseded", source: "restore_default" },
      { version: 4, state: "published", source: "revert" },
    ]);
  });

  it("an owner cannot revert to another studio's version or read another studio's rows", async () => {
    const foreign = (await adminQuery(`select id from public.studio_email_template_versions where studio_id=$1 limit 1`, [studio.studioId])).rows[0].id;
    await asUser(other.userId, (q) => q(`select * from public.save_email_template_draft($1,$2,0,$3,null)`, [other.studioId, KEY, CONTENT]));
    await asUser(other.userId, (q) => q(`select public.publish_email_template_draft($1,$2,1,0)`, [other.studioId, KEY]));
    await expect(
      asUser(other.userId, (q) => q(`select public.revert_email_template($1,$2,$3,1)`, [other.studioId, KEY, foreign])),
    ).rejects.toMatchObject({ code: "P0002" });
    const seen = await asUser(other.userId, (q) =>
      q(`select studio_id from public.studio_email_template_versions union all select studio_id from public.studio_email_branding`),
    );
    expect(seen.rows.every((r) => r.studio_id === other.studioId)).toBe(true);
    const memberSees = await asUser(member.userId, (q) => q(`select 1 from public.studio_email_template_versions where studio_id=$1`, [studio.studioId]));
    expect(memberSees.rowCount).toBe(0);
  });

  it("tables are read-only to clients; activation is service-role only; helpers are callable by no client role", async () => {
    await expect(
      asUser(studio.userId, (q) => q(`insert into public.studio_email_template_versions (studio_id, template_key, version, state, source, content) values ($1,$2,99,'draft','edit','{}')`, [studio.studioId, KEY])),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(asUser(studio.userId, (q) => q(`update public.studios set email_templates_activated_at = now() where id=$1`, [studio.studioId]))).rejects.toMatchObject({ code: "42501" });
    await expect(asUser(studio.userId, (q) => q(`select public.set_studio_email_templates_activation($1,true)`, [studio.studioId]))).rejects.toMatchObject({ code: "42501" });
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`select public.email_template_guard($1,$2)`, [studio.studioId, KEY]))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q(`select public.email_template_supersede_published($1,$2,0)`, [studio.studioId, KEY]))).rejects.toMatchObject({ code: "42501" });
    }
    for (const role of ["anon", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`select public.save_email_template_draft($1,$2,0,'{}',null)`, [studio.studioId, KEY]))).rejects.toMatchObject({ code: "42501" });
    }
    await expect(asRole("anon", (q) => q(`select * from public.studio_email_branding`))).rejects.toMatchObject({ code: "42501" });
    const at = await asRole("service_role", (q) => q(`select public.set_studio_email_templates_activation($1,true) as at`, [studio.studioId]));
    expect(at.rows[0].at).not.toBeNull();
  });

  it("the email-assets bucket is public, PNG/JPEG only, 1 MB, with no client object policy", async () => {
    const b = (await adminQuery(`select public, file_size_limit, allowed_mime_types from storage.buckets where id='studio-email-assets'`)).rows[0];
    expect(b).toEqual({ public: true, file_size_limit: "1048576", allowed_mime_types: ["image/png", "image/jpeg"] });
    const policies = await adminQuery(`select policyname from pg_policies where schemaname='storage' and tablename='objects' and (qual ilike '%studio-email-assets%' or with_check ilike '%studio-email-assets%')`);
    expect(policies.rows).toEqual([]);
  });
});
