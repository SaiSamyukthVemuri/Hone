import { readFileSync } from "node:fs";
import { isRepoMax } from "./helpers/migration-state";
import { expect, it } from "vitest";

const up = readFileSync("supabase/migrations/0713_books_import_audit_once.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0713_books_import_audit_once.down.sql", "utf8");

it("books-04 serializes only import completions, checking existing audit history after locking", () => {
  expect(isRepoMax("0713")).toBe(true);
  expect(up).toContain("volatile security invoker set search_path = pg_catalog, pg_temp");
  expect(up).toMatch(/before insert on public\.practice_finance_audit\s+for each row when \(new\.entity = 'import_batch' and new\.action = 'import' and new\.entity_id is not null\)/);
  expect(up).toMatch(/pg_advisory_xact_lock\(hashtextextended\(.+new\.studio_id.+new\.entity_id.+\s+if exists \([\s\S]+a\.studio_id = new\.studio_id and a\.entity_id = new\.entity_id\s+and a\.entity = 'import_batch' and a\.action = 'import'\s+\) then return null/);
  expect(down).toContain("drop trigger practice_import_audit_once on public.practice_finance_audit");
  expect(down).toContain("drop function books_internal.audit_import_once()");
  expect(down).toContain("drop index public.practice_import_audit_lookup");
  expect(up + down).not.toMatch(/\b(delete|truncate|update|unique)\b/i);
});
