import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

let studio: SeededStudio;
let other: SeededStudio;
let member: { userId: string; practitionerId: string };

const KEY = "appointment_reminder";
const SEEN_PUBLISHED = `(select coalesce(max(version), 0) from public.studio_email_template_versions where studio_id = $1 and template_key = $2 and state = 'published')`;
const CONTENT = { subject: [{ type: "text", value: "Reminder" }], sections: [], footer: { contact: true } };

const branding = (user: string, rev: number, studioId = studio.studioId, logo: string | null = null) =>
  asUser(user, (q) => q(`select * from public.save_studio_email_branding($1,$2,$3,$4)`, [studioId, rev, { designKey: "minimal" }, logo]));
const draft = (user: string, expected: number, studioId = studio.studioId) =>
  asUser(user, (q) => q(`select * from public.save_email_template_draft($1,$2,$3,${SEEN_PUBLISHED},$4,null)`, [studioId, KEY, expected, CONTENT]));
const publish = (draftVersion: number, publishedVersion: number, brandingRevision: number) =>
  asUser(studio.userId, (q) => q(`select * from public.publish_email_template_draft($1,$2,$3,$4,$5)`, [studio.studioId, KEY, draftVersion, publishedVersion, brandingRevision]));
const discard = (draftVersion: number, brandingRevision: number) =>
  asUser(studio.userId, (q) => q(`select public.discard_email_template_draft($1,$2,$3,$4)`, [studio.studioId, KEY, draftVersion, brandingRevision]));
const brandingRow = async () =>
  (await adminQuery(`select revision::int, settings, logo_path, draft_settings, draft_logo_path from public.studio_email_branding where studio_id=$1`, [studio.studioId])).rows[0];
const brandingHistory = async () =>
  (await adminQuery(`select revision::int, settings from public.studio_email_branding_versions where studio_id=$1 order by revision`, [studio.studioId])).rows;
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
    await expect(branding(studio.userId, 0)).rejects.toMatchObject({ code: "HN409" });
    await expect(branding(studio.userId, 1, studio.studioId, `studio/${other.studioId}/abcdefghijklmnop.png`)).rejects.toMatchObject({ code: "23514" });
    await expect(branding(studio.userId, 1, studio.studioId, "../../etc/passwd")).rejects.toMatchObject({ code: "23514" });
    const second = await branding(studio.userId, 1, studio.studioId, `studio/${studio.studioId}/abcdefghijklmnop.png`);
    expect(second.rows[0].revision).toBe("2");
  });

  it("a saved branding change is only a draft: what sending reads does not change", async () => {
    expect(await brandingRow()).toEqual({
      revision: 2, settings: {}, logo_path: null,
      draft_settings: { designKey: "minimal" }, draft_logo_path: `studio/${studio.studioId}/abcdefghijklmnop.png`,
    });
    expect(await brandingHistory()).toEqual([]);
  });

  it("one draft, one published version; publish, restore and revert keep history", async () => {
    await draft(studio.userId, 0);
    await expect(draft(studio.userId, 0)).rejects.toMatchObject({ code: "HN409" });
    await draft(studio.userId, 1);
    await expect(draft(studio.userId, 1), "a re-save takes a new version").rejects.toMatchObject({ code: "HN409" });
    await expect(publish(2, 1, 2)).rejects.toMatchObject({ code: "HN409" });
    expect((await brandingRow()).settings).toEqual({});
    await expect(publish(2, 0, 1)).rejects.toMatchObject({ code: "HN409" });
    await publish(2, 0, 2);
    expect(await brandingRow()).toMatchObject({ revision: 3, settings: { designKey: "minimal" }, logo_path: `studio/${studio.studioId}/abcdefghijklmnop.png`, draft_settings: null, draft_logo_path: null });
    expect(await brandingHistory()).toEqual([{ revision: 3, settings: { designKey: "minimal" } }]);
    await draft(studio.userId, 0);
    await publish(3, 2, 3);
    expect(await versions()).toEqual([
      { version: 2, state: "superseded", source: "edit" },
      { version: 3, state: "published", source: "edit" },
    ]);
    await asUser(studio.userId, (q) => q(`select public.restore_email_template_default($1,$2,3)`, [studio.studioId, KEY]));
    const v2 = (await adminQuery(`select id from public.studio_email_template_versions where studio_id=$1 and version=2`, [studio.studioId])).rows[0].id;
    await asUser(studio.userId, (q) => q(`select public.revert_email_template($1,$2,$3,4)`, [studio.studioId, KEY, v2]));
    expect(await versions()).toEqual([
      { version: 2, state: "superseded", source: "edit" },
      { version: 3, state: "superseded", source: "edit" },
      { version: 4, state: "superseded", source: "restore_default" },
      { version: 5, state: "published", source: "revert" },
    ]);
    expect(await brandingRow()).toMatchObject({ revision: 3, settings: { designKey: "minimal" } });
  });

  it("discard drops a branding draft; branding can be published on its own; an empty publish or discard is refused", async () => {
    await branding(studio.userId, 3);
    await discard(0, 4);
    expect(await brandingRow()).toMatchObject({ revision: 5, settings: { designKey: "minimal" }, draft_settings: null });
    await expect(discard(0, 5)).rejects.toMatchObject({ code: "HN409" });
    await expect(publish(0, 5, 5)).rejects.toMatchObject({ code: "HN409" });
    await asUser(studio.userId, (q) => q(`select * from public.save_studio_email_branding($1,5,$2,null)`, [studio.studioId, { designKey: "classic" }]));
    const r = await publish(0, 5, 6);
    expect(r.rows[0].id).toBeNull();
    expect(await brandingRow()).toMatchObject({ revision: 7, settings: { designKey: "classic" }, logo_path: null, draft_settings: null });
    expect((await brandingHistory()).map((h) => h.revision)).toEqual([3, 7]);
    expect((await versions()).at(-1)).toEqual({ version: 5, state: "published", source: "revert" });
  });

  it("a stale editor tab can neither overwrite a newer draft nor publish or discard a draft it has not seen", async () => {
    const tabs = await seedStudio("email-templates-stale-tabs");
    try {
      const save = (expected: number, subject: string) =>
        asUser(tabs.userId, (q) => q(`select * from public.save_email_template_draft($1,$2,$3,${SEEN_PUBLISHED},$4,null)`,
          [tabs.studioId, KEY, expected, { ...CONTENT, subject: [{ type: "text", value: subject }] }]));
      const first = await save(0, "Tab A, first");
      const seen = first.rows[0].version as number;
      const second = await save(seen, "Tab A, second");
      const latest = second.rows[0].version as number;
      expect(latest, "every save gives the draft a new version a stale tab cannot match").not.toBe(seen);
      await expect(save(seen, "Tab B, stale")).rejects.toMatchObject({ code: "HN409" });
      await expect(
        asUser(tabs.userId, (q) => q(`select public.publish_email_template_draft($1,$2,$3,0,0)`, [tabs.studioId, KEY, seen])),
      ).rejects.toMatchObject({ code: "HN409" });
      await expect(
        asUser(tabs.userId, (q) => q(`select public.discard_email_template_draft($1,$2,$3,0)`, [tabs.studioId, KEY, seen])),
      ).rejects.toMatchObject({ code: "HN409" });
      const kept = await adminQuery(`select content->'subject'->0->>'value' as subject from public.studio_email_template_versions where studio_id=$1 and state='draft'`, [tabs.studioId]);
      expect(kept.rows).toEqual([{ subject: "Tab A, second" }]);
      await asUser(tabs.userId, (q) => q(`select public.publish_email_template_draft($1,$2,$3,0,0)`, [tabs.studioId, KEY, latest]));
      await expect(
        asUser(tabs.userId, (q) => q(`select public.publish_email_template_draft($1,$2,$3,0,0)`, [tabs.studioId, KEY, latest])),
      ).rejects.toMatchObject({ code: "HN409" });
      await save(0, "Tab A, next draft");
      const next = (await adminQuery(`select version from public.studio_email_template_versions where studio_id=$1 and state='draft'`, [tabs.studioId])).rows[0].version;
      await expect(
        asUser(tabs.userId, (q) => q(`select public.publish_email_template_draft($1,$2,$3,0,0)`, [tabs.studioId, KEY, next])),
      ).rejects.toMatchObject({ code: "HN409" });
    } finally {
      await adminQuery(`delete from public.studios where id=$1`, [tabs.studioId]);
    }
  });

  it("a tab that saw no draft cannot save after another tab published, so it can never publish over that version", async () => {
    const tabs = await seedStudio("email-templates-stale-published");
    try {
      const save = (expectedDraft: number, expectedPublished: number, subject: string) =>
        asUser(tabs.userId, (q) => q(`select * from public.save_email_template_draft($1,$2,$3,$4,$5,null)`,
          [tabs.studioId, KEY, expectedDraft, expectedPublished, { ...CONTENT, subject: [{ type: "text", value: subject }] }]));
      const b = (await save(0, 0, "Tab B")).rows[0].version as number;
      await asUser(tabs.userId, (q) => q(`select public.publish_email_template_draft($1,$2,$3,0,0)`, [tabs.studioId, KEY, b]));
      await expect(save(0, 0, "Tab A, stale"), "tab A loaded before B published").rejects.toMatchObject({ code: "HN409" });
      expect((await adminQuery(`select count(*)::int as n from public.studio_email_template_versions where studio_id=$1 and state='draft'`, [tabs.studioId])).rows[0].n).toBe(0);
      const published = await adminQuery(`select content->'subject'->0->>'value' as subject from public.studio_email_template_versions where studio_id=$1 and state='published'`, [tabs.studioId]);
      expect(published.rows).toEqual([{ subject: "Tab B" }]);
      await save(0, b, "Tab A, after refresh");
    } finally {
      await adminQuery(`delete from public.studios where id=$1`, [tabs.studioId]);
    }
  });

  it("a discarded draft's version is never reused, so a tab that saw it cannot save over or publish a newer draft", async () => {
    const tabs = await seedStudio("email-templates-discard-reuse");
    try {
      const save = (expected: number, subject: string) =>
        asUser(tabs.userId, (q) => q(`select * from public.save_email_template_draft($1,$2,$3,${SEEN_PUBLISHED},$4,null)`,
          [tabs.studioId, KEY, expected, { ...CONTENT, subject: [{ type: "text", value: subject }] }]));
      const seen = (await save(0, "Tab A")).rows[0].version as number;
      await asUser(tabs.userId, (q) => q(`select public.discard_email_template_draft($1,$2,$3,0)`, [tabs.studioId, KEY, seen]));
      const fresh = (await save(0, "Tab B")).rows[0].version as number;
      expect(fresh, "the new draft takes a version the discarded one never had").not.toBe(seen);
      await expect(save(seen, "Tab A, stale")).rejects.toMatchObject({ code: "HN409" });
      await expect(
        asUser(tabs.userId, (q) => q(`select public.publish_email_template_draft($1,$2,$3,0,0)`, [tabs.studioId, KEY, seen])),
      ).rejects.toMatchObject({ code: "HN409" });
      const kept = await adminQuery(`select content->'subject'->0->>'value' as subject from public.studio_email_template_versions where studio_id=$1 and state='draft'`, [tabs.studioId]);
      expect(kept.rows).toEqual([{ subject: "Tab B" }]);
    } finally {
      await adminQuery(`delete from public.studios where id=$1`, [tabs.studioId]);
    }
  });

  it("an owner cannot revert to another studio's version or read another studio's rows", async () => {
    const foreign = (await adminQuery(`select id from public.studio_email_template_versions where studio_id=$1 limit 1`, [studio.studioId])).rows[0].id;
    await asUser(other.userId, (q) => q(`select * from public.save_email_template_draft($1,$2,0,${SEEN_PUBLISHED},$3,null)`, [other.studioId, KEY, CONTENT]));
    await asUser(other.userId, (q) => q(`select public.publish_email_template_draft($1,$2,1,0,0)`, [other.studioId, KEY]));
    await expect(
      asUser(other.userId, (q) => q(`select public.revert_email_template($1,$2,$3,1)`, [other.studioId, KEY, foreign])),
    ).rejects.toMatchObject({ code: "P0002" });
    const seen = await asUser(other.userId, (q) =>
      q(`select studio_id from public.studio_email_template_versions union all select studio_id from public.studio_email_branding union all select studio_id from public.studio_email_branding_versions`),
    );
    expect(seen.rows.every((r) => r.studio_id === other.studioId)).toBe(true);
    const memberSees = await asUser(member.userId, (q) => q(`select 1 from public.studio_email_template_versions where studio_id=$1`, [studio.studioId]));
    expect(memberSees.rowCount).toBe(0);
    const history = `select 1 from public.studio_email_branding_versions where studio_id=$1`;
    expect((await asUser(member.userId, (q) => q(history, [studio.studioId]))).rowCount).toBe(0);
    expect((await asUser(other.userId, (q) => q(history, [studio.studioId]))).rowCount).toBe(0);
    expect((await asUser(studio.userId, (q) => q(history, [studio.studioId]))).rowCount).toBe(2);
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
      await expect(asRole(role, (q) => q(`select public.email_branding_apply_draft($1,0,true)`, [studio.studioId]))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q(`select public.email_template_next_version($1,$2)`, [studio.studioId, KEY]))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q(`select * from public.studio_email_template_counters`))).rejects.toMatchObject({ code: "42501" });
    }
    for (const role of ["anon", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`select public.save_email_template_draft($1,$2,0,0,'{}',null)`, [studio.studioId, KEY]))).rejects.toMatchObject({ code: "42501" });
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

  it("a first design-only publish also publishes the default wording, so the design reaches sent emails", async () => {
    const { revision } = await brandingRow();
    await asUser(studio.userId, (q) => q(`select * from public.save_studio_email_branding($1,$2,$3,null)`, [studio.studioId, revision, { designKey: "soft_colour" }]));
    const r = await asUser(studio.userId, (q) => q(`select version, state, source, content from public.publish_email_template_draft($1,'portal_message',0,0,$2)`, [studio.studioId, revision + 1]));
    expect(r.rows).toEqual([{ version: 1, state: "published", source: "restore_default", content: null }]);
    expect((await brandingRow()).settings).toEqual({ designKey: "soft_colour" });
  });
});
