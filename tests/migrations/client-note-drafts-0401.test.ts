import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Migration 0401 source contract (HON-130): it re-creates ONE trigger function and nothing else, and everything outside the new guard is 0399's body.
const root = process.cwd();
const sql = readFileSync(join(root, "supabase/migrations/0401_client_note_drafts_budget_stale_save.sql"), "utf8");
const m0399 = readFileSync(join(root, "supabase/migrations/0399_client_note_drafts.sql"), "utf8");
const down = readFileSync(join(root, "supabase/rollbacks/0401_client_note_drafts_budget_stale_save.down.sql"), "utf8");
const fnOf = (s: string, name = "client_note_drafts_clear_on_budget") => {
  const from = s.indexOf(`create or replace function public.${name}()`);
  return s.slice(from, s.indexOf("\n$$;", from) + 4);
};
const code = (s: string) => s.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
const GUARD = /      -- 0401[\s\S]*?        exit;\n      end if;\n/;
const TS_GUARD = /  -- 0401 \(HON-130\): an update that changes NOTHING[\s\S]*?refreshed\n  end if;\n/;

describe("0401 source contract", () => {
  it("opens its own transaction with a local lock_timeout and commits", () => {
    expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
  });
  it("changes only the budget clear function: no table, policy, grant of execute, or other function", () => {
    expect([...sql.matchAll(/create or replace function ([\w.]+)\(/g)].map((x) => x[1])).toEqual(["public.client_note_drafts_guard", "public.client_note_drafts_clear_on_budget"]);
    expect(code(sql)).not.toMatch(/\b(create|alter|drop) (table|policy|trigger|index)\b/i);
    expect(code(sql)).not.toMatch(/\bgrant\b/i);
    expect(sql).toMatch(/revoke all privileges on function public\.client_note_drafts_clear_on_budget\(\) from public, anon, authenticated, service_role;/);
    expect(sql).toMatch(/revoke all privileges on function public\.client_note_drafts_guard\(\) from public, anon, authenticated, service_role;/);
    expect(sql).toContain("if not (v_set = any (coalesce(v_row.ended_generations, '{}'::uuid[]))) then");
  });
  it("the retention guard function is 0399's body plus the one timestamp block, byte for byte", () => {
    expect(fnOf(sql, "client_note_drafts_guard").replace(TS_GUARD, "")).toBe(fnOf(m0399, "client_note_drafts_guard"));
    expect(TS_GUARD.test(fnOf(sql, "client_note_drafts_guard"))).toBe(true);
    expect(fnOf(sql, "client_note_drafts_guard")).toContain("and new.updated_at is not distinct from old.updated_at");
  });
  it("is 0399's function body plus the one guard, byte for byte", () => {
    expect(fnOf(sql).replace(GUARD, "")).toBe(fnOf(m0399));
    expect(GUARD.test(fnOf(sql))).toBe(true);
    expect(fnOf(sql)).toMatch(/security definer\nset search_path = ''/);
  });
  it("the guard fires only for a NAMED, DIFFERENT generation on a LIVE row", () => {
    expect(sql).toContain("if v_set is not null and v_row.cleared_at is null and v_row.generation is not null and v_row.generation <> v_set then");
  });
  it("the down file restores 0399's function exactly", () => {
    expect(fnOf(down)).toBe(fnOf(m0399));
    expect(fnOf(down, "client_note_drafts_guard")).toBe(fnOf(m0399, "client_note_drafts_guard"));
    expect(down).toMatch(/extra ended_generations entries stay on live rows/);
    expect(down).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
  });
});
