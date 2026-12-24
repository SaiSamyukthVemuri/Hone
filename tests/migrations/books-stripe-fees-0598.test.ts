import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, isRepoMax } from "./helpers/migration-state";

// 0598: source contract. Behaviour is proved in tests/db/books-stripe-fees.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read("supabase/migrations/0598_books_stripe_fees.sql");
const DOWN = read("supabase/rollbacks/0598_books_stripe_fees.down.sql");
const has = (sql: string) => expect(UP).toContain(normalizeSql(sql));

describe("0598 Stripe's fee records for Books", () => {
  it("is the newest migration, once", () => {
    expect(isRepoMax("0598")).toBe(true);
    expect(countVersion("0598")).toBe(1);
  });

  it("each file runs in its own transaction with a lock timeout", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql.match(/\bcommit;/g)).toHaveLength(1);
    }
  });

  it("changes no existing row, and removes none", () => {
    const outside = UP.replace(/create (?:or replace )?function[\s\S]*?\$\$;/g, "");
    expect(outside).not.toMatch(/\b(update|delete from|insert into|truncate) public\./);
    expect(UP).not.toMatch(/drop table|drop column/);
  });

  it("gives the record command to the server only, and the start date to a signed-in owner only", () => {
    const record = "public.record_practice_stripe_records(uuid, text, boolean, jsonb, timestamptz, timestamptz, text)";
    const start = "public.set_practice_stripe_fees_from(uuid, date, text)";
    for (const fn of [record, start]) has(`revoke all on function ${fn} from public, anon, authenticated, service_role;`);
    has(`grant execute on function ${record} to service_role;`);
    has(`grant execute on function ${start} to authenticated;`);
    has("revoke all on public.practice_stripe_records, public.practice_stripe_reads from public, anon, authenticated, service_role;");
    has("grant select on public.practice_stripe_records, public.practice_stripe_reads to authenticated, service_role;");
  });
});
