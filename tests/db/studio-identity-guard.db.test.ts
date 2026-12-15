import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

import { adminQuery, adminTx, asUser, seedStudio, type SeededStudio } from "@/tests/db/helpers/harness";
import {
  RESERVED_STUDIO_SLUGS,
  isReservedStudioName,
  isReservedStudioSlug,
} from "@/lib/studios/reserved-identity";

// 0436 (AUD1878-04). An owner can write public.studios through the Data API ("studios: owners update", 0001),
// skipping every app check. These run as that owner (role authenticated + the owner's JWT claims) and prove the
// table itself refuses a Hone booking link or a Hone studio name, while a studio that already held one keeps it.

let owner: SeededStudio;

async function ownerUpdate(set: Record<string, string>): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  const cols = Object.keys(set);
  const sql = `update public.studios set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} where id = $1`;
  try {
    await asUser(owner.userId, (q) => q(sql, [owner.studioId, ...cols.map((c) => set[c])]));
    return { ok: true };
  } catch (e) {
    const err = e as { code?: string; message?: string; constraint?: string };
    return { ok: false, code: err.code ?? "", message: `${err.message ?? ""} ${err.constraint ?? ""}` };
  }
}

beforeAll(async () => {
  owner = await seedStudio("identity");
  await adminQuery(`update public.studios set slug = $2 where id = $1`, [owner.studioId, `willow-${owner.studioId.slice(0, 8)}`]);
});

describe("an owner's direct write of the booking slug", () => {
  it.each(["hone", "support", "security", "official", "billing", "www", "hone-support"])(
    "refuses the reserved slug %s",
    async (slug) => {
      const r = await ownerUpdate({ slug });
      expect(r).toMatchObject({ ok: false, code: "23514" });
      expect(!r.ok && r.message).toContain("studio_slug_reserved");
    },
  );

  it.each([
    ["uppercase", "Hone"],
    ["a non-ASCII lookalike", "h\u043Ene-help"],
    ["a space", "willow studio"],
    ["a leading hyphen", "-willow"],
  ])("refuses a slug with %s by its shape", async (_label, slug) => {
    const r = await ownerUpdate({ slug });
    expect(r).toMatchObject({ ok: false, code: "23514" });
    expect(!r.ok && r.message).toContain("studios_slug_format_ck");
  });

  it("CONTROL: an ordinary slug and the self-serve starter slug are written", async () => {
    expect(await ownerUpdate({ slug: `honest-${owner.studioId.slice(0, 8)}` })).toEqual({ ok: true });
    expect(await ownerUpdate({ slug: `studio-${randomUUID()}` })).toEqual({ ok: true });
  });
});

describe("an owner's direct write of the studio name", () => {
  it.each(["Hone", "Hone Support", "HONE - Billing", "\uFF28\uFF4F\uFF4E\uFF45 Help", "\u041D\u043En\u0435 Security", "H\u200Bone"])(
    "refuses %j",
    async (name) => {
      const r = await ownerUpdate({ name });
      expect(r).toMatchObject({ ok: false, code: "23514" });
      expect(!r.ok && r.message).toContain("studio_name_reserved");
    },
  );

  it("CONTROL: an ordinary name is written", async () => {
    expect(await ownerUpdate({ name: "Honest Physio" })).toEqual({ ok: true });
  });
});

describe("every writer, including the service and definer paths", () => {
  it("refuses a new studio named Hone Support or given the slug support", async () => {
    await expect(
      adminQuery(`insert into public.studios (name, owner_email) values ('Hone Support', 'x@harness.local')`),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      adminQuery(`insert into public.studios (name, owner_email, slug) values ('Willow', 'x@harness.local', 'support')`),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("nobody but the owner of the functions can call the helpers", async () => {
    const r = await adminQuery(
      `select r.role, f.fn, has_function_privilege(r.role, f.fn, 'execute') as can
         from (values ('anon'), ('authenticated'), ('service_role')) r(role)
        cross join (values ('public.hone_studio_slug_is_reserved(text)'), ('public.hone_studio_name_is_reserved(text)'),
                           ('public.studios_identity_guard()')) f(fn)`,
    );
    expect(r.rows.filter((row) => row.can)).toEqual([]);
  });
});

describe("a studio that already holds a Hone slug and name keeps working", () => {
  let legacy: SeededStudio;

  beforeAll(async () => {
    legacy = await seedStudio("identity-legacy");
    // Production had one such row on 7 Dec. Recreate it the way it came to exist: before 0436.
    await adminTx(async (q) => {
      await q(`alter table public.studios disable trigger studios_identity_guard`);
      await q(`update public.studios set slug = $2, name = 'Hone Demo' where id = $1`, [
        legacy.studioId,
        `hone-demo-${legacy.studioId.slice(0, 8)}`,
      ]);
      await q(`alter table public.studios enable trigger studios_identity_guard`);
    });
  });

  async function legacyUpdate(sql: string, params: unknown[] = []): Promise<unknown> {
    return asUser(legacy.userId, (q) => q(sql, [legacy.studioId, ...params]));
  }

  it("saves other settings, and re-saves the same slug and name unchanged", async () => {
    await expect(legacyUpdate(`update public.studios set timezone = 'Europe/London' where id = $1`)).resolves.toBeTruthy();
    await expect(legacyUpdate(`update public.studios set slug = slug, name = name where id = $1`)).resolves.toBeTruthy();
  });

  it("cannot move to another reserved slug or name", async () => {
    await expect(legacyUpdate(`update public.studios set slug = 'hone-other' where id = $1`)).rejects.toMatchObject({ code: "23514" });
    await expect(legacyUpdate(`update public.studios set name = 'Hone Other' where id = $1`)).rejects.toMatchObject({ code: "23514" });
  });
});

describe("the database and the app give the same answer", () => {
  it("for every reserved slug and a set of free ones", async () => {
    const slugs = [...RESERVED_STUDIO_SLUGS, "hone-x", "honest", "studio-hone", "willow", "supportive"];
    const r = await adminQuery(`select s, public.hone_studio_slug_is_reserved(s) as reserved from unnest($1::text[]) s`, [slugs]);
    for (const row of r.rows) expect(row.reserved, row.s).toBe(isReservedStudioSlug(row.s));
  });

  it("for names, including folded lookalikes", async () => {
    const names = [
      "Hone", " Hone Support", "HONE - Billing", "Hone's Team", "\u2605 Hone Official", "\uFF28\uFF4F\uFF4E\uFF45 Support",
      "\u041D\u043En\u0435 Support", "H\u200Bone Security", "\u0397\u039F\u039D\u0395", "\u043D\u03BF\u03BD\u03B5",
      "Honest Physio", "Honey Laser", "Studio Hone", "Phone Spa", "Hone2Fit", "Willow",
    ];
    const r = await adminQuery(`select n, public.hone_studio_name_is_reserved(n) as reserved from unnest($1::text[]) n`, [names]);
    for (const row of r.rows) expect(row.reserved, JSON.stringify(row.n)).toBe(isReservedStudioName(row.n));
  });
  it("folds away every invisible, bidi and variation-selector character the app strips, and Cyrillic shha", async () => {
    const hidden = ["\u200E", "\u200F", "\u202A", "\u202E", "\u2066", "\u2069", "\u061C", "\u2061", "\u2064", "\u034F",
      "\uFE00", "\uFE0F", "\u{E0100}", "\u{E01EF}", "\u{E0041}", "\u180E", "\u17B4", "\u00AD", "\uFEFF",
      "\u{1D173}", "\u{1BCA0}", "\u{E0001}", "\u115F", "\u1160", "\u3164", "\uFFA0"];
    const names = [...hidden.map((c) => `H${c}one Support`), "\u04BBone Support", "\u04BAone Support", "Ho\u03B7e Support"];
    const r = await adminQuery(`select n, public.hone_studio_name_is_reserved(n) as reserved from unnest($1::text[]) n`, [names]);
    for (const row of r.rows) {
      expect(row.reserved, JSON.stringify(row.n)).toBe(true);
      expect(isReservedStudioName(row.n), JSON.stringify(row.n)).toBe(true);
    }
    expect(r.rows).toHaveLength(names.length);
  });
});
