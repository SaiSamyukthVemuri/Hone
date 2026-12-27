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
const n = (sql: string) => normalizeSql(sql);

const NEW = [
  "claim_hone_another_studio(uuid,text,uuid,text,text)",
  "owe_studio_welcome_email(uuid,text)",
  "claim_studio_welcome_email(uuid)",
  "finish_studio_welcome_email(uuid,uuid,boolean)",
  "hone_set_cancel_schedule(uuid,timestamptz,timestamptz)",
  "finish_hone_cancel_change(uuid,boolean,timestamptz,timestamptz)",
  "record_hone_cancel_schedule(text,text,uuid,uuid,timestamptz,timestamptz)",
  // Codex review fixes (7 Dec): the welcome email's frozen message, the owner's policy acceptance, the owner lock and the
  // admin path's locked owner check-and-invite.
  "freeze_studio_welcome_email(uuid,uuid,jsonb)",
  "hone_stamp_signup_consent(uuid)",
  "hone_lock_owner_signup(text)",
  "hone_admin_invite_studio_owner(uuid,text,text,boolean)",
];
const INTERNAL = [
  "hone_set_cancel_schedule(uuid,timestamptz,timestamptz)",
  "hone_stamp_signup_consent(uuid)",
  "hone_lock_owner_signup(text)",
];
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

  // Codex P2 4819923160 / 4819923167 (#1878, 7 Dec): one frozen message per delivery key, and no retry past 23 hours from
  // the first send (the provider keeps a key for 24), as 0413 does for signup alerts.
  it("the welcome email freezes its message per key and stops ambiguous retries 23 hours after the first send", () => {
    const fn = (name: string) => {
      const start = N.indexOf(`create function public.${name}(`);
      expect(start, name).toBeGreaterThanOrEqual(0);
      return N.slice(start, N.indexOf("$$;", N.indexOf("$$", start) + 2));
    };
    expect(N).toContain(n("check (status in ('pending','sending','sent','unconfirmed'))"));
    expect(N).toContain(n("payload jsonb check (payload is null or jsonb_typeof(payload) = 'object')"));
    expect(N).toContain(n("first_send_at timestamptz"));
    const claim = fn("claim_studio_welcome_email");
    const expire = claim.indexOf(n("set status='unconfirmed'"));
    expect(expire).toBeGreaterThan(0);
    expect(claim.slice(expire, claim.indexOf(";", expire))).toContain(n("first_send_at <= now() - interval '23 hours'"));
    expect(claim.indexOf(n("first_send_at is null or first_send_at > now() - interval '23 hours'"))).toBeGreaterThan(expire);
    const freeze = fn("freeze_studio_welcome_email");
    expect(freeze).toContain(n("payload = coalesce(payload, p_payload)"));
    expect(freeze).toContain(n("first_send_at = coalesce(first_send_at, now())"));
    expect(freeze).toContain(n("where studio_id = p_studio and lease = p_lease and status = 'sending' and lease_until > now()"));
    expect(freeze).toContain(n("(first_send_at is null or first_send_at > now() - interval '23 hours')"));
    expect(freeze).toContain(n("returning payload"));
    const finish = fn("finish_studio_welcome_email");
    expect(finish).toContain(n("delivery_key = case when p_sent then delivery_key else gen_random_uuid() end"));
    expect(finish).toContain(n("payload = case when p_sent then payload end"));
    expect(finish).toContain(n("first_send_at = case when p_sent then first_send_at end"));
  });

  // Codex P2 4817689370: both purchase commands record the current policies on the OPEN purchase with the server's versions,
  // and a provisioned owner membership carries them.
  it("a purchase records the current policies, and a provisioned owner membership carries them", () => {
    expect(N).toContain(n("add column terms_accepted_at timestamptz"));
    expect(N).toContain(n("add column privacy_version text"));
    const stamp = N.slice(N.indexOf(n("create function public.hone_stamp_signup_consent(")));
    expect(stamp.slice(0, stamp.indexOf("$$;", stamp.indexOf("$$") + 2))).toContain(
      n("set terms_accepted_at = now(), terms_version = public.current_terms_version(), privacy_accepted_at = now(), privacy_version = public.current_privacy_version() where id = p_attempt and state = 'open';"),
    );
    expect(body("claim_hone_signup")).toContain(n("perform public.hone_stamp_signup_consent(a.id);"));
    const another = N.slice(N.indexOf(n("create function public.claim_hone_another_studio(")));
    expect(another.slice(0, another.indexOf(n("end $$;")))).toContain(n("perform public.hone_stamp_signup_consent(a.id);"));
    expect(body("hone_finish_paid_attempt")).toContain(
      n("insert into public.practitioners(studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version) values (target, a.user_id, a.owner_name, verified_email, 'owner', true, a.terms_accepted_at, a.terms_version, a.privacy_accepted_at, a.privacy_version);"),
    );
  });

  // Codex P2 4818364629: one owner-scoped lock serializes paid provisioning's choice of studio with the admin path's owner
  // check-and-invite.
  it("paid provisioning and the admin path's owner check-and-invite hold the same owner lock", () => {
    const lock = N.slice(N.indexOf(n("create function public.hone_lock_owner_signup(")));
    expect(lock.slice(0, lock.indexOf(n("end $$;")))).toContain(
      n("perform pg_advisory_xact_lock(hashtextextended('hone_owner_signup:' || lower(btrim(coalesce(p_email, ''))), 0));"),
    );
    const apply = body("apply_hone_billing_invoice");
    const locked = apply.indexOf(n("perform public.hone_lock_owner_signup(verified_email);"));
    expect(locked).toBeGreaterThan(0);
    expect(locked).toBeLessThan(apply.indexOf(n("candidates := public.hone_paid_attempt_candidates(")));
    const finish = body("hone_finish_paid_attempt");
    expect(finish.indexOf(n("perform public.hone_lock_owner_signup(verified_email);"))).toBeGreaterThan(0);
    expect(finish.indexOf(n("perform public.hone_lock_owner_signup(verified_email);"))).toBeLessThan(finish.indexOf(n("insert into public.studios(")));
    const invite = N.slice(N.indexOf(n("create function public.hone_admin_invite_studio_owner(")));
    const ib = invite.slice(0, invite.indexOf(n("end $$;")));
    const at = ib.indexOf(n("perform public.hone_lock_owner_signup(v_email);"));
    expect(at).toBeGreaterThan(0);
    expect(ib.indexOf(n("return 'needs_confirmation';"))).toBeGreaterThan(at);
    expect(ib).toContain(n("s.id <> p_studio"));
    expect(ib).toContain(n("a.state in ('open','paid') or a.held_at is not null"));
    expect(ib.indexOf(n("insert into public.pending_invitations("))).toBeGreaterThan(ib.indexOf(n("return 'needs_confirmation';")));
  });

  it("the rollback refuses while a second-studio purchase exists or a cancellation is scheduled, and keeps Front Desk listings", () => {
    expect(ND).toContain("where intent = 'another'");
    expect(ND).toContain("where cancel_at is not null or change_target = 'resume'");
    expect(ND).toContain("raise exception");
    expect(ND).not.toMatch(/delete from public\.platform_rollout_studios/);
    expect(ND).toContain("create unique index hone_signup_one_purchase on public.hone_signup_attempts(user_id)where state <> 'expired';");
    expect(ND).toContain("revoke all on public.hone_due_subscription_notices from public,anon,authenticated,service_role;");    for (const f of ["freeze_studio_welcome_email(uuid,uuid,jsonb)", "hone_admin_invite_studio_owner(uuid,text,text,boolean)",
      "hone_stamp_signup_consent(uuid)", "hone_lock_owner_signup(text)"]) expect(ND).toContain(`drop function if exists public.${f};`);
    expect(ND).toContain("drop constraint hone_signup_attempts_consent_shape;");
    expect(ND).toContain("drop column terms_accepted_at;");
  });
});
