import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const read = (p: string) => readFileSync(p, "utf8");
const up = read("supabase/migrations/0553_stale_save_hn409.sql");
const down = read("supabase/rollbacks/0553_stale_save_hn409.down.sql");

const SOURCES = [
  ["supabase/migrations/0161_service_order_and_colors.sql", "create or replace function public.reorder_studio_service("],
  ["supabase/migrations/0357_cancellation_fee_tiers.sql", "create function public.save_cancellation_fee_rules("],
  ["supabase/migrations/0357_cancellation_fee_tiers.sql", "create function public.set_cancellation_fee_rules_enabled("],
  ["supabase/migrations/0408_portal_redesign_default.sql", "create or replace function public.edit_studio_portal_presentation("],
] as const;

function functionBlock(sql: string, head: string): string {
  const start = sql.indexOf(head);
  expect(start, head).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf("\n$$;", start) + "\n$$;".length;
  return sql.slice(start, end).replace("create function public.", "create or replace function public.");
}

const latest = SOURCES.map(([file, head]) => functionBlock(read(file), head));
const replaced = (sql: string) =>
  SOURCES.map(([, head]) => functionBlock(sql, head.replace("create function public.", "create or replace function public.")));

describe("0553 stale saves raise HN409 so PostgREST answers", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0553")).toBe(true);
  });

  it("changes only the stale raise's SQLSTATE in each latest body", () => {
    const now = replaced(up);
    now.forEach((body, i) => {
      expect(body).not.toContain("'40001'");
      expect(body).toContain("errcode = 'HN409'");
      expect(body.replaceAll("errcode = 'HN409'", "errcode = '40001'")).toBe(latest[i]);
    });
  });

  it("the down file restores each latest body byte for byte", () => {
    expect(replaced(down)).toEqual(latest);
  });

  it("restates the existing grants and wraps both directions in transactions", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql).toContain("grant execute on function public.reorder_studio_service(uuid, uuid, text, integer) to authenticated, service_role;");
      expect(sql).toContain("revoke execute on function public.save_cancellation_fee_rules(uuid, bigint, integer, text, integer, text, integer, text) from public, anon, authenticated, service_role;");
      expect(sql).toContain("revoke execute on function public.set_cancellation_fee_rules_enabled(uuid, bigint, boolean) from public, anon, authenticated, service_role;");
      expect(sql).toContain("revoke all on function public.edit_studio_portal_presentation(uuid,integer,text,jsonb) from public, anon, authenticated, service_role;");
    }
  });
});
