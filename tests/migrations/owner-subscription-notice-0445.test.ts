import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0445 (HON-203): source contract. Behaviour is proved in tests/db/owner-subscription-notices-0445.db.test.ts.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0445")}`, "utf8");
const N = normalizeSql(stripComments(UP));
const n = (sql: string) => normalizeSql(sql);
const DOWN = normalizeSql(stripComments(readFileSync("supabase/rollbacks/0445_owner_subscription_notice_claim.down.sql", "utf8")));

describe("0445 owner subscription notice claim", () => {
  it("is the repository's newest migration", () => {
    expect(isRepoMax("0445")).toBe(true);
  });

  it("runs in its own transaction with a lock timeout, and only adds the one claim", () => {
    expect(N.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
    expect(N.trimEnd().endsWith(n("commit;"))).toBe(true);
    expect(N.match(/create (or replace )?function/g)).toEqual(["create function"]);
    expect(N).toContain(n("create function public.claim_hone_owner_subscription_notice() returns jsonb"));
    expect(N).not.toMatch(/authorize_hone_subscription_notice\s*\(\s*p_/);
    expect(N).not.toMatch(/drop |alter table|create or replace view/);
  });

  it("claims with no recipient filter, under the same lease, retry window and 23-hour review rule as 0387", () => {
    expect(N).not.toMatch(/p_recipient|lower\(d\.recipient\)/);
    expect(N).toContain(n("for update of n skip locked"));
    expect(N).toContain(n("n.first_send_at > now()-interval '23 hours'"));
    expect(N).toContain(n("jsonb_build_object('needs_review',true)"));
    expect(N).toContain(n("set lease=token,retry_at=now()+interval '5 minutes'"));
  });

  it("revokes from every role, then grants the service role only", () => {
    expect(N).toContain(n("revoke all on function public.claim_hone_owner_subscription_notice() from public, anon, authenticated, service_role;"));
    expect(N).toContain(n("grant execute on function public.claim_hone_owner_subscription_notice() to service_role;"));
    expect(N.match(/grant execute/g)).toHaveLength(1);
  });

  it("rolls back by dropping only that function", () => {
    expect(DOWN).toContain(n("drop function if exists public.claim_hone_owner_subscription_notice();"));
    expect(DOWN.match(/drop /g)).toHaveLength(1);
  });
});
