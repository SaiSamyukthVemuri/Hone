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

  // 0437 (Sam, 7 Dec) restated claim_hone_signup and apply_hone_billing_invoice so only the operator's invitation
  // (operator_origin) blocks a claim or holds a first payment. 0444 replaces both, last writer wins, so its bodies must be
  // 0437's with ONLY the country changes, and its rollback must put 0437's bodies back, not 0430's.
  const M0437 = readFileSync(`supabase/migrations/${fileForVersion("0437")}`, "utf8");
  const body = (src: string, start: string) => {
    const i = src.indexOf(start);
    expect(i, start).toBeGreaterThanOrEqual(0);
    return src.slice(i, src.indexOf("$$;", i) + 3);
  };
  const CLAIM = "public.claim_hone_signup(p_user uuid, p_plan text, p_studio text, p_owner text";
  const APPLY = "create or replace function public.apply_hone_billing_invoice(";
  const ON_0437: Array<[string, string, string, Array<[string, string]>]> = [
    ["claim_hone_signup", "create or replace function " + CLAIM, "create function " + CLAIM, [
      ["create or replace function " + CLAIM + ")", "create function " + CLAIM + ", p_country text)"],
      ["begin\n  select email", "begin\n  if p_country is null or p_country not in ('CA','US') then return jsonb_build_object('state','country_required'); end if;\n  select email"],
      ["owner_name,owner_email)\n    values(p_user,p_plan,btrim(p_studio),btrim(p_owner),verified_email)", "owner_name,owner_email,payment_country)\n    values(p_user,p_plan,btrim(p_studio),btrim(p_owner),verified_email,p_country)"],
      ["'plan',a.plan,'email'", "'plan',a.plan,'country',a.payment_country,'email'"],
    ]],
    ["apply_hone_billing_invoice", APPLY, APPLY, [
      ["hone_paid_attempt_blocker(a.plan, candidates[1])", "hone_paid_attempt_blocker(a.plan, candidates[1], a.payment_country)"],
    ]],
  ];

  it.each(ON_0437)("re-states 0437's %s with only the country changes, keeping operator_origin", (_name, from0437, in0444, subs) => {
    let expected = body(M0437, from0437);
    expect(expected).toContain("operator_origin");
    for (const [from, to] of subs) {
      expect(expected.split(from).length - 1, from).toBe(1);
      expected = expected.replace(from, to);
    }
    expect(body(UP, in0444)).toBe(expected);
    // Every definition of the function in 0444 counts, not just the first: a later create or replace would win at apply.
    const plain = (sql: string) => sql.replace(/^create or replace function/, "create function");
    const defs = [...UP.matchAll(new RegExp(`^create (or replace )?function public\\.${_name}\\(`, "gm"))];
    expect(defs.length).toBeGreaterThanOrEqual(1);
    for (const d of defs) expect(plain(UP.slice(d.index, UP.indexOf("$$;", d.index) + 3))).toBe(plain(expected));
  });

  it("the rollback restores 0437's claim_hone_signup and apply_hone_billing_invoice verbatim", () => {
    expect(DOWN).toContain(body(M0437, "create or replace function " + CLAIM).replace(/^create or replace function/, "create function"));
    expect(DOWN).toContain(body(M0437, APPLY));
  });

  it("refuses to apply without 0437's operator_origin column, which its plpgsql bodies read only at call time", () => {
    const c = stripComments(UP);
    const guard = c.slice(0, c.indexOf("alter table public.hone_signup_attempts add column payment_country"));
    expect(guard).toContain("column_name = 'operator_origin'");
    expect(guard).toContain("raise exception '0444:");
  });

  it("replaces none of 0437's other objects", () => {
    for (const name of ["hone_paid_attempt_candidates", "hone_admin_invite_studio_owner", "hone_pending_invitation_origin_guard",
      "hone_revoke_team_invitations_on_purchase", "hone_owe_booking_page_review", "studio_booking_page_reviews"])
      expect(stripComments(UP)).not.toMatch(new RegExp(`(create|drop|alter)[^;]*\\b${name}\\b`));
  });

  it("the rollback refuses while a purchase records a non-US country and restores the dropped signatures", () => {
    expect(ND).toContain("raise exception '0444 rollback refused");
    expect(ND).toContain("create function public.claim_hone_signup(p_user uuid,p_plan text,p_studio text,p_owner text)");
    expect(ND).toContain("create function public.hone_paid_attempt_blocker(p_plan text,p_target uuid)");
    expect(ND).toContain("drop column payment_country");
  });
});
