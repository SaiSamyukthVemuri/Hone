import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0623_refused_text_email_fallback.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0623_refused_text_email_fallback.down.sql", "utf8");

it("is the newest migration, applied before the job that calls it", () => {
  expect(fileForVersion("0623")).toBe("0623_refused_text_email_fallback.sql");
  expect(isRepoMax("0623")).toBe(true);
  expect(up.split("\n").slice(0, 3).join("\n")).toContain("-- ORDER: apply this BEFORE the application change ships");
  for (const sql of [up, down]) expect(sql.trimEnd().endsWith("commit;")).toBe(true);
});

it("adds one command for the server only, turns nothing on and changes no table", () => {
  const outside = up.replace(/\$\$[\s\S]*?\$\$/g, "");
  expect(outside.match(/create function/g)).toHaveLength(1);
  expect(outside).not.toMatch(/alter table|insert into|^\s*update |set default/im);
  expect(up).toContain("grant execute on function public.take_refused_text_fallbacks(integer) to service_role;");
  expect(up).toMatch(/revoke all[^;]* on function public\.take_refused_text_fallbacks\(integer\) from public, anon, authenticated, service_role;/);
  expect(down).toContain("drop function if exists public.take_refused_text_fallbacks(integer);");
});
