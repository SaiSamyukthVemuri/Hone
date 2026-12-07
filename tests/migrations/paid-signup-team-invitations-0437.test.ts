import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0437 (AUD1878-06/07). Behaviour: tests/db/paid-signup-team-invitations-0437.db.test.ts. This pins the shape: 0424 and
// 0430 are sealed, so 0437 re-states three of their functions, and the ONLY change allowed is the invited_by condition.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0437")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0437_paid_signup_team_invitations_and_page_review.down.sql", "utf8");
const file = (prefix: string) => readFileSync(`supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.startsWith(prefix))}`, "utf8");
const M0424 = file("0424_");
const M0430 = file("0430_");

function fn(src: string, start: string): string {
  const i = src.indexOf(start);
  if (i < 0) throw new Error(`${start} not found`);
  return src.slice(i, src.indexOf("$$;", i) + 3);
}

const REDEFINED: Array<[string, string, string, string]> = [
  ["hone_paid_attempt_candidates", "create function public.hone_paid_attempt_candidates(", M0424, " and i.invited_by is null"],
  ["claim_hone_signup", "create or replace function public.claim_hone_signup(", M0430, "\n               and invited_by is null)"],
  ["apply_hone_billing_invoice", "create or replace function public.apply_hone_billing_invoice(", M0430, "\n                  and i.invited_by is null)"],
];

describe("0437 paid signup: team invitations and booking page review", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0437")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each(REDEFINED)("re-states %s exactly as sealed, with only the invited_by condition added", (_name, start, sealed, added) => {
    const original = fn(sealed, start).replace(/^create function/, "create or replace function");
    const now = fn(UP, start.replace(/^create function/, "create or replace function"));
    expect(now).toContain(added);
    const withoutAddition = now.replace(added, added.startsWith("\n") ? ")" : "");
    expect(withoutAddition).toBe(original);
  });

  it("the rollback restores the three sealed definitions verbatim", () => {
    for (const [, start, sealed] of REDEFINED) {
      const original = fn(sealed, start).replace(/^create function/, "create or replace function");
      expect(DOWN).toContain(original);
    }
  });

  it.each([
    ["hone_revoke_team_invitations_on_purchase", ""],
    ["hone_owe_booking_page_review", ""],
  ])("revokes the new trigger function %s from all four roles by name and grants it to nobody", (name, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, name, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, name, args)).toEqual([]);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("the review table is service-role only: no write grant to anon or authenticated, no insert for anyone", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("revoke all on public.studio_booking_page_reviews from public,anon,authenticated,service_role;");
    expect(c).toContain("grant select,update(reviewed_at,reviewed_by)on public.studio_booking_page_reviews to service_role;");
    expect(c).not.toMatch(/grant[^;]*studio_booking_page_reviews to [^;]*(anon|authenticated)/);
  });
});
