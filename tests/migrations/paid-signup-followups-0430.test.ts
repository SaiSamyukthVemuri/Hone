import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0430 (HON-70, #1878): source contract. Behaviour is proved in tests/db/paid-signup-followups-0430.db.test.ts.
const UP = readFileSync(`supabase/migrations/${fileForVersion("0430")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0430_paid_signup_another_studio_and_period_end_cancel.down.sql", "utf8");
const N = normalizeSql(stripComments(UP));
const ND = normalizeSql(stripComments(DOWN));

const NEW = [
  "claim_hone_another_studio(uuid,text,uuid,text,text)",
  "owe_studio_welcome_email(uuid,text)",
  "claim_studio_welcome_email(uuid)",
  "finish_studio_welcome_email(uuid,uuid,boolean)",
  "hone_set_cancel_schedule(uuid,timestamptz,timestamptz)",
  "finish_hone_cancel_change(uuid,boolean,timestamptz,timestamptz)",
  "record_hone_cancel_schedule(text,text,uuid,uuid,timestamptz,timestamptz)",
];
const INTERNAL = ["hone_set_cancel_schedule(uuid,timestamptz,timestamptz)"];
const REPLACED = [
  "claim_hone_signup",
  "apply_hone_billing_invoice",
  "hone_finish_paid_attempt",
  "request_hone_subscription_change",
  "my_hone_billing_status",
  "apply_hone_restart_invoice",
];

const body = (name: string) => {
  const start = N.indexOf(`create or replace function public.${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  return N.slice(start, N.indexOf("$$;", N.indexOf("$$", start) + 2));
};

describe("0430 paid signup follow-ups", () => {
  it("is one file, and opens its own transaction with lock_timeout, up and down", () => {
    expect(countVersion("0430")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("revokes every new command from public, anon, authenticated AND service_role, then grants service_role only the API commands", () => {
    const revoke = N.match(/revoke all on function ([^;]*?)from public,anon,authenticated,service_role;/);
    expect(revoke).not.toBeNull();
    for (const f of NEW) expect(revoke![1]).toContain("public." + f);
    const grant = N.match(/grant execute on function ([^;]*?)to service_role;/);
    expect(grant).not.toBeNull();
    for (const f of NEW.filter((x) => !INTERNAL.includes(x))) expect(grant![1]).toContain("public." + f);
    for (const f of INTERNAL) expect(grant![1]).not.toContain("public." + f);
    expect(N).not.toMatch(/to (anon|authenticated)\b/);
  });

  it("replaces the applied commands in place (frozen files untouched, grants kept) and never creates them anew", () => {
    for (const name of REPLACED) {
      expect(N).toContain(`create or replace function public.${name}(`);
      expect(N).not.toContain(`create function public.${name}(`);
    }
  });

  it("the welcome email table has row-level security and no API role holds any privilege on it", () => {
    expect(N).toContain("alter table public.studio_welcome_emails enable row level security;");
    expect(N).toContain("revoke all on public.studio_welcome_emails from public,anon,authenticated,service_role;");
    expect(N).not.toMatch(/grant [a-z, ]+ on (table )?public\.studio_welcome_emails/);
  });

  it("Front Desk is listed only by provisioning, only for a provisioned Studio-plan studio, and the platform mode is never written", () => {
    expect(N).not.toMatch(/update public\.platform_rollouts/);
    expect(N.match(/insert into public\.platform_rollout_studios/g)).toHaveLength(1);
    const finish = body("hone_finish_paid_attempt");
    const listing = finish.indexOf("insert into public.platform_rollout_studios");
    expect(listing).toBeGreaterThan(finish.indexOf("if outcome = 'provisioned' then"));
    expect(listing).toBeGreaterThan(finish.indexOf("if a.plan = 'studio' then"));
    expect(finish).not.toMatch(/delete from public\.platform_rollout_studios/);
  });

  it("an 'another' attempt skips R3 only AFTER the held, duplicate and already-provisioned answers", () => {
    const apply = body("apply_hone_billing_invoice");
    const branch = apply.indexOf("if a.intent = 'another' then");
    expect(branch).toBeGreaterThan(apply.indexOf("if a.held_at is not null then return 'held';end if;"));
    expect(branch).toBeGreaterThan(apply.indexOf("if a.state='paid' then return 'already_provisioned';end if;"));
    expect(branch).toBeGreaterThan(apply.indexOf("if not found then return 'duplicate';end if;"));
    expect(branch).toBeLessThan(apply.indexOf("candidates := public.hone_paid_attempt_candidates"));
  });

  it("the first signup's lookup is narrowed to intent 'first', and the old one-purchase index is replaced by both guarantees", () => {
    expect(body("claim_hone_signup")).toContain("where user_id=p_user and intent='first' and state <> 'expired'");
    expect(N).toContain("drop index public.hone_signup_one_purchase;");
    expect(N).toContain("create unique index hone_signup_one_first on public.hone_signup_attempts(user_id)where intent = 'first' and state <> 'expired';");
    expect(N).toContain("create unique index hone_signup_one_open on public.hone_signup_attempts(user_id)where state = 'open';");
  });

  it("a cancellation schedule never stamps canceled_at, so only the subscription's actual end starts the lock", () => {
    for (const name of ["hone_set_cancel_schedule", "finish_hone_cancel_change", "record_hone_cancel_schedule"]) {
      const start = N.indexOf(`create function public.${name}(`);
      expect(start).toBeGreaterThanOrEqual(0);
      const fn = N.slice(start, N.indexOf("$$;", N.indexOf("$$", start) + 2));
      expect(fn).not.toMatch(/canceled_at\s*=/);
    }
  });

  it("the rollback refuses while a second-studio purchase exists or a cancellation is scheduled, and keeps Front Desk listings", () => {
    expect(ND).toContain("where intent = 'another'");
    expect(ND).toContain("where cancel_at is not null or change_target = 'resume'");
    expect(ND).toContain("raise exception");
    expect(ND).not.toMatch(/delete from public\.platform_rollout_studios/);
    expect(ND).toContain("create unique index hone_signup_one_purchase on public.hone_signup_attempts(user_id)where state <> 'expired';");
    expect(ND).toContain("revoke all on public.hone_due_subscription_notices from public,anon,authenticated,service_role;");
  });
});
