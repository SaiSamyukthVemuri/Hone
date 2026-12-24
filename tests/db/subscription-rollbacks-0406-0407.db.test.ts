import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";

// The 0406 and 0407 rollbacks (#1878 production plan): each down runs twice, then a re-up restores the catalog exactly
// (pg_get_functiondef md5 and the grants). Both are function-only. 0406's function was replaced again by 0430, so the
// database's CURRENT definition is captured first and reinstalled afterwards (pg_get_functiondef is a complete CREATE OR
// REPLACE statement); afterAll reinstalls it whatever happened, so later files see the head catalog. Files run serially.
const UP_0406 = readFileSync("supabase/migrations/0406_subscription_cancel_keeps_pending_change.sql", "utf8");
const DOWN_0406 = readFileSync("supabase/rollbacks/0406_subscription_cancel_keeps_pending_change.down.sql", "utf8");
const UP_0407 = readFileSync("supabase/migrations/0407_release_hone_checkout_generation.sql", "utf8");
const DOWN_0407 = readFileSync("supabase/rollbacks/0407_release_hone_checkout_generation.down.sql", "utf8");
const M0389 = readFileSync("supabase/migrations/0389_subscription_self_service.sql", "utf8");

const REQUEST = "public.request_hone_subscription_change(uuid,text,uuid,text)";
const RELEASE = "public.release_hone_checkout_generation(uuid,uuid,integer)";
const def = async (fn: string) =>
  (await adminQuery(`select pg_get_functiondef(to_regprocedure($1)) as d`, [fn])).rows[0].d as string | null;
const md5 = async (fn: string) =>
  (await adminQuery(`select md5(pg_get_functiondef(to_regprocedure($1))) as m`, [fn])).rows[0].m as string | null;
const src = async (fn: string) =>
  (await adminQuery(`select prosrc from pg_proc where oid = to_regprocedure($1)`, [fn])).rows[0]?.prosrc as string | undefined;
const grants = async (fn: string) =>
  (
    await adminQuery(
      `select r.rolname as role, has_function_privilege(r.rolname, to_regprocedure($1), 'execute') as x
         from pg_roles r where r.rolname in ('anon','authenticated','service_role') order by 1`,
      [fn],
    )
  ).rows;
const body = (sql: string, opener: string) => {
  const start = sql.indexOf(opener);
  return sql.slice(sql.indexOf("$$", start) + 2, sql.indexOf("$$;", start));
};

let headRequest: string | null = null;
afterAll(async () => {
  try {
    if (headRequest) await adminQuery(headRequest);
    if (!(await def(RELEASE))) await adminQuery(UP_0407);
  } finally {
    await closePool();
  }
});

describe("0407 down", () => {
  it("drops the release function, runs again, and the re-up restores the same definition and grants", async () => {
    const before = await md5(RELEASE);
    const acl = await grants(RELEASE);
    expect(before).not.toBeNull();
    expect(acl).toEqual([
      { role: "anon", x: false },
      { role: "authenticated", x: false },
      { role: "service_role", x: true },
    ]);
    await adminQuery(DOWN_0407);
    expect(await def(RELEASE)).toBeNull();
    await adminQuery(DOWN_0407);
    expect(await def(RELEASE)).toBeNull();
    await adminQuery(UP_0407);
    expect(await md5(RELEASE)).toBe(before);
    expect(await grants(RELEASE)).toEqual(acl);
  });
});

describe("0406 down", () => {
  it("restores 0389's body, runs again, and re-up then the head definition restore the catalog exactly", async () => {
    headRequest = await def(REQUEST);
    const before = await md5(REQUEST);
    const acl = await grants(REQUEST);
    expect(acl).toEqual([
      { role: "anon", x: false },
      { role: "authenticated", x: true },
      { role: "service_role", x: false },
    ]);
    await adminQuery(DOWN_0406);
    expect(await src(REQUEST)).toBe(body(M0389, "create function public.request_hone_subscription_change("));
    const once = await md5(REQUEST);
    await adminQuery(DOWN_0406);
    expect(await md5(REQUEST)).toBe(once);
    expect(await grants(REQUEST)).toEqual(acl);
    await adminQuery(UP_0406);
    expect(await src(REQUEST)).toBe(body(UP_0406, "create or replace function public.request_hone_subscription_change("));
    await adminQuery(headRequest!);
    expect(await md5(REQUEST)).toBe(before);
    expect(await grants(REQUEST)).toEqual(acl);
  });
});
