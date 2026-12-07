import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0444 (HON-89, Sam 7 Dec): source contract. Behaviour is proved in tests/db/paid-signup-country-0444.db.test.ts.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0444")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0444_paid_signup_studio_country.down.sql", "utf8");
const N = normalizeSql(stripComments(UP));
const ND = normalizeSql(stripComments(DOWN));

const fn = (sql: string, head: string) => {
  const start = sql.indexOf(head);
  expect(start).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf("$$;", sql.indexOf("$$", start) + 2));
};

describe("0444 paid signup studio country", () => {
  it("is one file, and opens its own transaction with lock_timeout, up and down", () => {
    expect(countVersion("0444")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("drops the country-less purchase commands and the US-only blocker rather than leaving them as overloads", () => {
    for (const sig of ["claim_hone_signup(uuid,text,text,text)", "claim_hone_another_studio(uuid,text,uuid,text,text)", "hone_paid_attempt_blocker(text,uuid)"])
      expect(N).toContain(`drop function public.${sig};`);
    expect(N).toContain("create function public.claim_hone_signup(p_user uuid,p_plan text,p_studio text,p_owner text,p_country text)");
    expect(N).toMatch(/create function public\.claim_hone_another_studio\(p_user uuid,p_plan text,p_request uuid,p_studio text,p_owner text,\s?p_country text\)/);
  });

  it("revokes every new function from public, anon, authenticated AND service_role, and grants only the two claims to service_role", () => {
    const revoke = N.match(/revoke all on function ([^;]*?)from public,anon,authenticated,service_role;/);
    expect(revoke).not.toBeNull();
    for (const f of ["claim_hone_signup(uuid,text,text,text,text)", "claim_hone_another_studio(uuid,text,uuid,text,text,text)",
      "hone_paid_attempt_blocker(text,uuid,text)", "hone_signup_currency(text)"]) expect(revoke![1]).toContain("public." + f);
    const grant = N.match(/grant execute on function ([^;]*?)to service_role;/);
    expect(grant![1]).toContain("public.claim_hone_signup(uuid,text,text,text,text)");
    expect(grant![1]).toContain("public.claim_hone_another_studio(uuid,text,uuid,text,text,text)");
    expect(grant![1]).not.toContain("blocker");
    expect(grant![1]).not.toContain("currency");
    expect(N).not.toMatch(/to (anon|authenticated)\b/);
  });

  it("the studio's jurisdiction comes from the purchase's country, never a hard-coded US/usd", () => {
    const finish = fn(N, "create or replace function public.hone_finish_paid_attempt(");
    expect(finish).toContain("set_studio_payment_jurisdiction(target,a.payment_country,");
    expect(finish).not.toMatch(/'US'\s*,\s*'usd'/);
    expect(N).not.toMatch(/\('US'\s*,\s*'usd'\)/);
    const blocker = fn(N, "create function public.hone_paid_attempt_blocker(");
    expect(blocker).toContain("is distinct from(p_country,public.hone_signup_currency(p_country))");
    for (const caller of ["apply_hone_billing_invoice", "resolve_held_hone_signup"])
      expect(fn(N, `create or replace function public.${caller}(`)).toContain("hone_paid_attempt_blocker(a.plan,");
  });

  it("a purchase's country is CA or US and never null", () => {
    expect(N).toContain("add column payment_country text check(payment_country in('CA','US'))");
    expect(N).toContain("alter column payment_country set not null");
    expect(N).toContain("select case p_country when 'CA' then 'cad' when 'US' then 'usd' end;");
  });

  it("the rollback refuses while a purchase records a non-US country and restores the dropped signatures", () => {
    expect(ND).toContain("raise exception '0444 rollback refused");
    expect(ND).toContain("create function public.claim_hone_signup(p_user uuid,p_plan text,p_studio text,p_owner text)");
    expect(ND).toContain("create function public.hone_paid_attempt_blocker(p_plan text,p_target uuid)");
    expect(ND).toContain("drop column payment_country");
  });
});
