import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0443")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0443_payment_refund_failure_reviews.down.sql", "utf8");

const FUNCTIONS: Array<[string, string, string[]]> = [
  ["mark_payment_refund_reviewed", "uuid,uuid", ["authenticated"]],
  ["get_payment_refund_failure_reviews", "uuid,uuid[]", ["authenticated"]],
  ["payment_refund_failure_reviews_guard", "", []],
];

describe("0443 an owner marks a failed refund reviewed", () => {
  it("is the repository maximum, one file, and opens its own transaction with lock_timeout inside it, up and down", () => {
    expect(isRepoMax("0443")).toBe(true);
    expect(countVersion("0443")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each(FUNCTIONS)("revokes %s from all four roles by name and grants only what it needs", (fn, args, roles) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(roles);
  });

  it("grants no blanket execute and no write on the new table", () => {
    const c = normalizeSql(stripComments(UP));
    expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(c).toContain("revoke all on public.payment_refund_failure_reviews from public,anon,authenticated,service_role;");
    expect(c).not.toMatch(/grant (insert|update|delete)[^;]*payment_refund_failure_reviews/);
  });

  it("the command resolves the caller's membership, then ownership, before it reads the refund, and writes only through its own insert and the audit helper", () => {
    const body = stripComments(UP).split("create function public.mark_payment_refund_reviewed")[1].split("$$;")[0];
    const actor = body.indexOf("session_actor_practitioner(p_studio_id)");
    const own = body.indexOf("is_studio_owner(p_studio_id)");
    const readRefund = body.indexOf("from public.payment_refunds");
    expect(actor).toBeGreaterThan(-1);
    expect(actor).toBeLessThan(own);
    expect(own).toBeLessThan(readRefund);
    expect(body).toContain("perform public.write_appointment_audit(");
    expect(body.match(/\binsert into\b/g)).toHaveLength(1);
    expect(body).not.toMatch(/\b(update|delete from)\s+public\./);
  });

  it("is not money-shaped, so the jurisdiction universe check does not refuse it", () => {
    const table = stripComments(UP).split("create table public.payment_refund_failure_reviews")[1].split(");")[0];
    expect(table).not.toMatch(/\bcurrency\b|_cents\b|stripe_account_id/);
  });
});
