import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, isRepoMax } from "./helpers/migration-state";

// 0603: source contract. Behaviour is proved in tests/db/late-payment-agreement-0603.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync("supabase/" + path, "utf8")));
const UP = read("migrations/0603_late_payment_agreement.sql");
const DOWN = read("rollbacks/0603_late_payment_agreement.down.sql");
const BEFORE = read("migrations/0481_paid_signup_expired_operator_invitations.sql");
const blocker = (sql: string) => /create or replace function public\.hone_paid_attempt_blocker[\s\S]*?end; ?\$\$;/.exec(sql)![0];

describe("0603, a late payment and an offered studio", () => {
  it("is the newest migration and exists once", () => {
    expect(isRepoMax("0603")).toBe(true);
    expect(countVersion("0603")).toBe(1);
  });

  it("changes one function and refuses an unknown body", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql.match(/create or replace function/g)).toHaveLength(1);
      expect(sql).toContain("raise exception '0603");
      expect(sql).not.toMatch(/\bgrant\b|\brevoke\b|create table|alter table|drop (table|function|trigger)|\bupdate public|\binsert\b|\bdelete\b/i);
    }
  });

  it("adds one answer after the others, so it hides none of them, and the way back is the 0481 body", () => {
    expect(blocker(DOWN)).toBe(blocker(BEFORE));
    const [head, tail] = blocker(UP).split(/when exists ?\(select 1 from public\.hone_studio_agreements/);
    expect(tail).toMatch(/then 'studio_has_agreement' end; ?\$\$;$/);
    expect(head.trimEnd()).toBe(blocker(BEFORE).replace(/end; ?\$\$;$/, "").trimEnd());
  });

  it("a purchase that names its studio is stopped by every answer but this one, in all three places that ask", () => {
    const plan = read("migrations/0601_plan_for_an_existing_studio.sql");
    expect(plan.match(/nullif\(public\.hone_paid_attempt_blocker\([^)]*\), ?'studio_has_agreement'\)/g)).toHaveLength(2);
    expect(plan).toMatch(/nullif\(public\.hone_paid_attempt_blocker\([^)]*\),\s?case when a\.intent\s?=\s?'existing' then 'studio_has_agreement' end\)\s?is not null/);
  });
});
