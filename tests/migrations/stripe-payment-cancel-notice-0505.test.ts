import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, migrationState } from "./helpers/migration-state";

// 0505: source contract. Behaviour is proved in tests/db/stripe-payment-cancel-notice-0505.db.test.ts.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0505")}`, "utf8");
const N = normalizeSql(stripComments(UP));
const n = (sql: string) => normalizeSql(sql);
const DOWN = normalizeSql(stripComments(readFileSync("supabase/rollbacks/0505_stripe_payment_cancel_notice.down.sql", "utf8")));
const SIG = "public.record_hone_subscription_ended(text,text,uuid,uuid,text)";

describe("0505 Stripe payment cancellation notice", () => {
  it("retains 0505 below the 0556 ownership hook", () => {
    const state = migrationState();
    expect(state.versions).toContain("0505");
    expect(state.repo_migration_max_number).toBeGreaterThan(505);
  });

  it("runs in its own transaction with a lock timeout and leaves 0389's cancellation record in place", () => {
    expect(N.trimStart().startsWith(n("begin; set local lock_timeout = '5s';"))).toBe(true);
    expect(N.trimEnd().endsWith(n("commit;"))).toBe(true);
    expect(N.match(/create (or replace )?function/g)).toEqual(["create function"]);
    expect(N).not.toMatch(/drop function|create or replace function public\.record_hone_subscription_canceled/);
  });

  it("adds the one notice kind and owes it only for Stripe's payment_failed reason, once per subscription", () => {
    expect(N).toContain(n("check (kind in ('receipt','warning','paused','cancel_scheduled','payment_canceled'))"));
    expect(N).toContain(n("if p_reason='payment_failed' then"));
    expect(N).toContain(n("values(p_attempt,p_subscription,'payment_canceled') on conflict do nothing"));
  });

  it("revokes from every role, then grants the service role only", () => {
    expect(N).toContain(n(`revoke all on function ${SIG} from public, anon, authenticated, service_role;`));
    expect(N).toContain(n(`grant execute on function ${SIG} to service_role;`));
    expect(N.match(/grant execute/g)).toHaveLength(1);
  });

  it("rolls back the function, the view branch and the kind", () => {
    expect(DOWN).toContain(n(`drop function if exists ${SIG};`));
    expect(DOWN).toContain(n("delete from public.hone_subscription_notices where kind='payment_canceled';"));
    expect(DOWN).toContain(n("check (kind in ('receipt','warning','paused','cancel_scheduled'))"));
  });
});
