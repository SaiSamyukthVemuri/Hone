import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0654: source contract. Behaviour is proved in tests/db/studio-signup-alerts.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const command = (sql: string) => sql.slice(sql.indexOf("create or replace function public.claim_due_signup_alerts"), sql.indexOf("$$;", sql.indexOf("create or replace function public.claim_due_signup_alerts")));
const UP = read(`supabase/migrations/${fileForVersion("0654")}`);
const DOWN = read("supabase/rollbacks/0654_signup_alert_claim_limit.down.sql");

it("exists once", () => expect(countVersion("0654")).toBe(1));

it("chooses the rows once, before the update", () => {
  expect(command(UP)).toMatch(/with due as materialized\s*\(/);
  expect(command(UP)).not.toMatch(/ in \(\s*select/);
});

it("goes back to exactly the command of 0413", () => {
  expect(command(DOWN)).toBe(command(read(`supabase/migrations/${fileForVersion("0413")}`)));
});
