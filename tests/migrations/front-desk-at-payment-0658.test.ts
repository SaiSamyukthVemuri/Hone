import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion } from "./helpers/migration-state";

// 0658: source contract. Behaviour is proved in tests/db/front-desk-at-payment-0658.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync("supabase/" + path, "utf8")));
const UP = read("migrations/0658_front_desk_at_payment.sql");
const DOWN = read("rollbacks/0658_front_desk_at_payment.down.sql");
const blocker = (sql: string) => /create or replace function public\.hone_paid_attempt_blocker[\s\S]*?end; ?\$\$;/.exec(sql)![0];
const pins = (sql: string) => [...sql.matchAll(/\('public\.(\w+)\([^)]*\)', ?'([0-9a-f]{32})'\)/g)].map((m) => m[1] + " " + m[2]);

describe("0658, the front desk when a plan is paid", () => {
  it("exists once, and its file says that it goes before the application", () => {
    expect(countVersion("0658")).toBe(1);
    expect(readFileSync("supabase/migrations/0658_front_desk_at_payment.sql", "utf8")).toMatch(/^-- ORDER: apply this BEFORE the application change ships/);
  });

  it("is one transaction, changes no row and gives nobody a right", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql).not.toMatch(/\bgrant\b|create table|alter table|\bupdate public|\binsert\b|\bdelete\b/i);
    }
    expect(UP).toContain(normalizeSql("revoke all on function public.hone_lock_front_desk(uuid) from public, anon, authenticated, service_role;"));
  });

  it("checks four exact bodies before it changes them; the way back checks its own four and ends at the first", () => {
    const back = pins(DOWN);
    expect(pins(UP)).toHaveLength(4);
    expect(back).toHaveLength(8);
    expect(back.slice(4)).toEqual(pins(UP));
    expect(back.slice(0, 4).every((pin, i) => pin !== back[i + 4])).toBe(true);
  });

  it("the way back has the rule of 0603, and the new rule adds one answer to it, before the agreement", () => {
    const earlier = blocker(read("migrations/0603_late_payment_agreement.sql"));
    expect(blocker(DOWN)).toBe(earlier);
    const added = /when\(select count\(\*\)from public\.studio_receptionists.*?then 'seat_limit' /.exec(blocker(UP))![0];
    expect(added).toContain(normalizeSql("case p_plan when 'solo' then 0 else greatest(1, public.front_desk_seat_limit(p_target)) end"));
    expect(blocker(UP).replace(added, "")).toBe(earlier);
    expect(blocker(UP).indexOf(added)).toBeLessThan(blocker(UP).indexOf("'studio_has_agreement'"));
  });

  it("each place takes the owner's lock before the front desk's, and asks after both", () => {
    expect(UP.match(/perform public\.hone_lock_front_desk\(/g)).toHaveLength(3);
    expect(UP).toMatch(/hone_lock_owner_signup\(\(select u\.email[^;]*;\s*perform public\.hone_lock_front_desk\(a\.target_studio_id\);\s*reason := /);
    expect(UP).toMatch(/hone_lock_owner_signup\(verified_email\);\s*perform public\.hone_lock_front_desk\(p_studio\);\s*if not/);
    const payment = read("migrations/0481_paid_signup_expired_operator_invitations.sql");
    const owner = payment.indexOf("public.hone_lock_owner_signup(verified_email);");
    expect(owner).toBeGreaterThan(-1);
    expect(owner).toBeLessThan(payment.indexOf("reason := public.hone_paid_attempt_blocker(a.plan,candidates[1]"));
  });
});
