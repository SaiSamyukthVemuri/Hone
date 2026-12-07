import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Migration 0403 source contract (HON-130): it re-creates ONE function, and everything but the existing-key exemption is 0399's body.
const root = process.cwd();
const sql = readFileSync(join(root, "supabase/migrations/0403_client_note_drafts_cap_retry.sql"), "utf8");
const m0399 = readFileSync(join(root, "supabase/migrations/0399_client_note_drafts.sql"), "utf8");
const down = readFileSync(join(root, "supabase/rollbacks/0403_client_note_drafts_cap_retry.down.sql"), "utf8");
const fnOf = (s: string) => {
  const from = s.indexOf("create or replace function public.client_note_drafts_cap()");
  return s.slice(from, s.indexOf("\n$$;", from) + 4);
};
const code = (s: string) => s.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
const EXISTING_KEY_RULE = /     and not exists \(\n       select 1 from public\.client_note_drafts k\n       where k\.practitioner_id = new\.practitioner_id and k\.client_id = new\.client_id and k\.kind = new\.kind and k\.target = new\.target\n     \)\n/;

describe("0403 source contract", () => {
  it("opens its own transaction with a local lock_timeout and commits", () => {
    expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
  });
  it("changes only the cap function: no table, policy, trigger, index or grant of execute, and no other function", () => {
    expect([...sql.matchAll(/create or replace function ([\w.]+)\(/g)].map((x) => x[1])).toEqual(["public.client_note_drafts_cap"]);
    expect(code(sql)).not.toMatch(/\b(create|alter|drop) (table|policy|trigger|index)\b/i);
    expect(code(sql)).not.toMatch(/\bgrant\b/i);
    expect(sql).toContain("revoke all privileges on function public.client_note_drafts_cap() from public, anon, authenticated, service_role;");
  });
  it("the function is 0399's body plus the one existing-key exemption, with the same 200 limit and tombstone exemption", () => {
    const up = fnOf(sql);
    expect(up).toMatch(EXISTING_KEY_RULE);
    const stripped = up.replace(EXISTING_KEY_RULE, "").split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
    const old = fnOf(m0399).split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
    expect(stripped).toBe(old);
    expect(up).toContain("new.cleared_at is null");
    expect(up).toContain(">= 200");
  });
  it("the rollback restores 0399's definition exactly", () => {
    const strip = (s: string) => fnOf(s).split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
    expect(strip(down)).toBe(strip(m0399));
    expect(down).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
    expect(down.trimEnd().endsWith("commit;")).toBe(true);
  });
});
