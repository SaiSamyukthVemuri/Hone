import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0453")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0453_refund_review_per_failure.down.sql", "utf8");

const FUNCTIONS: Array<[string, string, string[]]> = [
  ["payment_refunds_failure_seq", "", []],
  ["payment_refund_failure_reviews_guard", "", []],
  ["mark_payment_refund_reviewed", "uuid,uuid", ["authenticated"]],
  ["get_payment_refund_failure_reviews", "uuid,uuid[]", ["authenticated"]],
];

describe("0453 a refund review mark counts for one failure only", () => {
  it("is the repository maximum, one file, and opens its own transaction with lock_timeout inside it, up and down", () => {
    expect(isRepoMax("0453")).toBe(true);
    expect(countVersion("0453")).toBe(1);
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

  it("grants no blanket execute and writes no row: both new columns are filled by their default", () => {
    const c = stripComments(UP);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
    const top = c.replace(/\$\$[\s\S]*?\$\$/g, "");
    expect(top).not.toMatch(/\b(update|insert into|delete from)\s+public\./i);
    expect(top).toMatch(/add column failure_seq integer not null default 1;/);
    expect(top).toMatch(/add column refund_failure_seq integer not null default 1;/);
  });

  it("the mark, its guard and its reader all compare the failure generation", () => {
    const c = stripComments(UP);
    const body = (name: string) => c.split(`function public.${name}`)[1].split("$$;")[0];
    expect(body("payment_refund_failure_reviews_guard")).toContain("r.failure_seq is distinct from new.refund_failure_seq");
    expect(body("mark_payment_refund_reviewed")).toContain("f.refund_failure_seq = r.failure_seq");
    expect(body("mark_payment_refund_reviewed")).toMatch(/values \([^)]*r\.failure_seq, actor\)/);
    expect(body("get_payment_refund_failure_reviews")).toContain("f.refund_failure_seq = r.failure_seq");
  });

  it("the rollback drops what 0453 adds", () => {
    const d = stripComments(DOWN);
    expect(d).toContain("drop trigger payment_refunds_failure_seq_trg on public.payment_refunds;");
    expect(d).toContain("drop function public.payment_refunds_failure_seq();");
    expect(d).toContain("drop column refund_failure_seq;");
    expect(d).toContain("drop column failure_seq;");
    expect(d).not.toContain("failure_seq =");
  });
});
