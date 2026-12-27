import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0424 (HON-87): source contract. Behaviour is proved in tests/db/paid-signup-one-studio-rules.db.test.ts.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0424")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0424_paid_signup_one_studio_rules.down.sql", "utf8");
const N = normalizeSql(stripComments(UP));
const ND = normalizeSql(stripComments(DOWN));

const ALL = [
  "hone_paid_attempt_blocker(text,uuid)",
  "hone_paid_attempt_candidates(uuid,text)",
  "hone_finish_paid_attempt(uuid,uuid,text,text,text)",
  "apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)",
  "resolve_held_hone_signup(uuid,text,uuid,text)",
  "hone_owner_signup_state(text)",
];
const SERVICE = ALL.slice(3);

describe("0424 paid signup one-studio rules", () => {
  it("is one file, and opens its own transaction with lock_timeout, up and down", () => {
    expect(countVersion("0424")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("revokes every function it defines from public, anon, authenticated AND service_role, then grants service_role only the three commands", () => {
    const revoke = N.match(/revoke all on function ([^;]*?)from public,anon,authenticated,service_role;/);
    expect(revoke).not.toBeNull();
    for (const f of ALL) expect(revoke![1]).toContain("public." + f);
    const grant = N.match(/grant execute on function ([^;]*?)to service_role;/);
    expect(grant).not.toBeNull();
    for (const f of SERVICE) expect(grant![1]).toContain("public." + f);
    for (const f of ALL.slice(0, 3)) expect(grant![1]).not.toContain("public." + f);
    expect(N).not.toMatch(/to (anon|authenticated)\b/);
  });

  it("a held attempt always keeps its subscription: the shape check requires customer, subscription and invoice", () => {
    expect(N).toContain("constraint hone_signup_held_shape check");
    expect(N).toContain("held_at is null or(state = 'open' and held_reason is not null and held_invoice is not null and customer_id is not null and subscription_id is not null)");
  });

  it("a held purchase answers 'held' BEFORE any candidate is chosen, so no later first-invoice event re-decides it (Codex P2)", () => {
    const apply = N.slice(N.indexOf("create or replace function public.apply_hone_billing_invoice"));
    const guard = apply.indexOf("if a.held_at is not null then return 'held';end if;");
    expect(guard).toBeGreaterThan(apply.indexOf("if a.state='paid' then return 'already_provisioned';end if;"));
    expect(guard).toBeLessThan(apply.indexOf("candidates := public.hone_paid_attempt_candidates"));
    expect(guard).toBeLessThan(apply.indexOf("public.hone_finish_paid_attempt"));
  });

  it("the rollback refuses while any purchase is held, and restores grants on the apply command", () => {
    expect(ND).toContain("where held_at is not null");
    expect(ND).toContain("raise exception");
    expect(ND).toMatch(/grant execute on function public\.apply_hone_billing_invoice\([^)]*\)to service_role;/);
  });
});
