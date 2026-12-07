import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0436 (AUD1878-04): the shape of the studio identity migration. Its behaviour is proved on a database in
// tests/db/studio-identity-guard.db.test.ts; the app/database list agreement in tests/lib/studios/reserved-identity.test.ts.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0436")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0436_studio_identity_guard.down.sql", "utf8");

describe("0436 studio identity guard", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0436")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each([
    ["hone_studio_slug_is_reserved", "text"],
    ["hone_studio_name_is_reserved", "text"],
    ["studios_identity_guard", ""],
  ])("revokes %s from all four roles by name and grants it to nobody", (fn, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual([]);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("validates the slug shape and judges reserved values only when they are written or changed", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("alter table public.studios validate constraint studios_slug_format_ck;");
    expect(c).toContain("before insert or update of slug,name on public.studios");
    expect(c).toContain("(tg_op = 'INSERT' or new.slug is distinct from old.slug)");
    expect(c).toContain("(tg_op = 'INSERT' or new.name is distinct from old.name)");
  });

  it("the rollback removes every object 0436 adds", () => {
    const c = normalizeSql(stripComments(DOWN));
    for (const s of [
      "drop trigger if exists studios_identity_guard on public.studios;",
      "drop function if exists public.studios_identity_guard();",
      "drop function if exists public.hone_studio_name_is_reserved(text);",
      "drop function if exists public.hone_studio_slug_is_reserved(text);",
      "alter table public.studios drop constraint if exists studios_slug_format_ck;",
    ]) expect(c).toContain(s);
  });
});
