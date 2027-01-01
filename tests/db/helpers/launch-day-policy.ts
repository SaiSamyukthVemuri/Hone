// The state of launch day: the database saves the publish day of the pages, as after 0596. Before 0596 it still names EARLIER, and
// Hone refuses every purchase. A purchase test needs the first state. It is set here for one file on the local test database and
// put back afterwards. With 0596 in the tree, tests/migrations/policy-version-0596.test.ts compares this text with the migration.

import { afterAll, beforeAll } from "vitest";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { adminQuery, adminTx } from "./harness";
import { NAMES, policyVersionSql, releasedPolicySql } from "./policy-version-sql";

const bodies = async (): Promise<string[]> =>
  (await adminQuery("select pg_get_functiondef(p.oid) as sql from pg_proc p where p.pronamespace='public'::regnamespace and p.proname = any($1) order by 1", [NAMES])).rows.map((r) => r.sql);

/** The publish day means the shipped functions themselves, never a copy that always answers one day: that would hide a fault in 0664. */
export const setPolicyVersion = (day: string) =>
  adminTx(async (q) => { for (const sql of day === POLICY_PUBLISHED_ON ? releasedPolicySql() : policyVersionSql(day)) await q(sql); });

/** Call it after afterAll(closePool): the last hook runs first, so the versions go back while the connection is open. */
export function databaseSavesPolicyOf(day: string = POLICY_PUBLISHED_ON): void {
  let before: string[] = [];
  beforeAll(async () => {
    before = await bodies();
    if (before.length !== NAMES.length) throw new Error("expected the two policy version functions");
    // A database that names this day already is tested with the functions it has.
    if ((await adminQuery("select public.current_terms_version() as now")).rows[0].now !== day) await setPolicyVersion(day);
  });
  afterAll(async () => {
    await adminTx(async (q) => { for (const sql of before) await q(sql); });
    if ((await bodies()).join() !== before.join()) throw new Error("the policy versions were not put back");
  });
}
