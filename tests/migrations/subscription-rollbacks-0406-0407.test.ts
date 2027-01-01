import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The production plan for 0406 and 0407 (#1878) needs a rollback for each. Both are function-only: 0406 replaces
// request_hone_subscription_change, 0407 adds release_hone_checkout_generation. Neither down touches a table, column or row,
// so neither has anything to refuse. Their behaviour (down, down again, re-up) is proven on a database in
// tests/db/subscription-rollbacks-0406-0407.db.test.ts.
const read = (p: string) => readFileSync(p, "utf8");
const DOWN_0406 = read("supabase/rollbacks/0406_subscription_cancel_keeps_pending_change.down.sql");
const DOWN_0407 = read("supabase/rollbacks/0407_release_hone_checkout_generation.down.sql");
const M0389 = read("supabase/migrations/0389_subscription_self_service.sql");
const code = (sql: string) => sql.replace(/--.*$/gm, "");

const block = (sql: string, opener: string) => {
  const start = sql.indexOf(opener);
  expect(start, opener).toBeGreaterThan(-1);
  return sql.slice(sql.indexOf("public.request_hone_subscription_change(", start), sql.indexOf("end $$;\n", start) + "end $$;\n".length);
};

describe("0406 and 0407 rollbacks", () => {
  it.each([["0406", DOWN_0406], ["0407", DOWN_0407]])("%s down opens its own transaction and arms lock_timeout inside it", (_n, sql) => {
    const body = code(sql).trim();
    expect(body.startsWith("begin;\nset local lock_timeout = '5s';")).toBe(true);
    expect(body.endsWith("commit;")).toBe(true);
    expect(body.match(/\bbegin;/g)).toHaveLength(1);
  });

  it("0406 down restores 0389's request_hone_subscription_change byte for byte, with 0389's grants restated by name", () => {
    expect(block(DOWN_0406, "create or replace function public.request_hone_subscription_change(")).toBe(
      block(M0389, "create function public.request_hone_subscription_change("),
    );
    expect(code(DOWN_0406)).toContain(
      "revoke all on function public.request_hone_subscription_change(uuid,text,uuid,text) from public,anon,authenticated,service_role;",
    );
    expect(code(DOWN_0406)).toContain("grant execute on function public.request_hone_subscription_change(uuid,text,uuid,text) to authenticated;");
    expect(code(DOWN_0406).match(/\bgrant\b/g)).toHaveLength(1);
  });

  it("neither down touches a table, a column or a row (outside the restored function's own body)", () => {
    for (const sql of [code(DOWN_0406), code(DOWN_0407)].map((s) => s.replace(/\$\$[\s\S]*?\$\$/g, ""))) {
      expect(sql).not.toMatch(/\b(alter|drop)\s+table\b|\b(delete\s+from|truncate|update\s+public\.|insert\s+into)\b/i);
    }
  });

  it("0407 down drops only 0407's function, idempotently, and creates nothing", () => {
    const stmts = code(DOWN_0407).split(";").map((s) => s.trim()).filter(Boolean);
    expect(stmts).toEqual([
      "begin",
      "set local lock_timeout = '5s'",
      "drop function if exists public.release_hone_checkout_generation(uuid, uuid, integer)",
      "commit",
    ]);
  });
});
