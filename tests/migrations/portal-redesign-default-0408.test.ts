import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCensus, stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0408: the redesigned client portal is the default and the classic portal is an explicit stored choice.
// Source contract; behaviour is proved in tests/db/portal-presentation.db.test.ts.
// NO isRepoMax pin: 0405-0407 are reserved by open PRs, so a pin here goes red in composition.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0408")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0408_portal_redesign_default.down.sql", "utf8");
const ORIGINAL = readFileSync("supabase/migrations/0398_studio_portal_presentations.sql", "utf8");
const FN = "edit_studio_portal_presentation";
const ARGS = "uuid,integer,text,jsonb";

describe("0408 portal redesign default", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0408")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("adds the classic switch, keeps existing unpublished rows on the classic portal, and lets service_role read only the switch", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("add column if not exists classic boolean not null default false;");
    expect(c).toContain("update public.studio_portal_presentations set classic = true where published is null and not classic;");
    expect(c).toContain("check(not classic or published is null)");
    expect(c.match(/grant select[^;]*on public\.studio_portal_presentations[^;]*;/g)).toEqual([
      "grant select(classic)on public.studio_portal_presentations to service_role;",
    ]);
    expect(c).not.toMatch(/\bdraft\b[^;]*to service_role/);
  });
  it("revokes the command from all four roles by name and grants it to authenticated only", () => {
    const c = stripComments(UP);
    expect(revokedRoles(c, FN, ARGS)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, FN, ARGS)).toEqual(["authenticated"]);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
  });
  it("the live command sets classic only by an explicit switch, clears it on publish and never on save", () => {
    const dir = "supabase/migrations";
    const census = buildCensus(readdirSync(dir).filter(f => f.endsWith(".sql")).sort()
      .map(name => ({ name, sql: readFileSync(`${dir}/${name}`, "utf8") })));
    const live = [...census.functions.values()].filter(d => d.schema === "public" && d.name === FN);
    expect(live).toHaveLength(1);
    const body = normalizeSql(live[0].body);
    expect(body).toContain("classic = case p_operation when 'publish' then false when 'classic' then true else classic end");
    expect(body).toContain("published = case p_operation when 'publish' then draft when 'classic' then null else published end");
    expect(body).toContain("values(p_studio_id,1,p_draft,p_operation = 'classic')on conflict(studio_id)do nothing");
    expect(body).toContain("if p_operation = 'save' or(p_operation = 'classic' and p_revision = 0)then");
  });
  it("the down file restores the 0398 command byte-for-byte and its grants, then drops the switch", () => {
    const i = ORIGINAL.indexOf(`create or replace function public.${FN}(`);
    const block = ORIGINAL.slice(i, ORIGINAL.indexOf("\n$$;\n", i) + "\n$$;\n".length);
    expect(block.length).toBeGreaterThan(1000);
    expect(DOWN.split(block)).toHaveLength(2);
    const c = stripComments(DOWN);
    expect(revokedRoles(c, FN, ARGS)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, FN, ARGS)).toEqual(["authenticated"]);
    expect(c).toMatch(/drop column if exists classic;/);
    expect(c.indexOf("drop constraint")).toBeLessThan(c.indexOf("drop column"));
  });
});
