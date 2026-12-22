-- 0535 (QA-P10-01, Sam 17 Dec 2026): an invitation links a membership only to an account that proves it owns the
-- invited email. The shared link authority (explicit acceptance and automatic reconciliation) now requires the
-- account's email confirmed AND either an auth identity for that email marked email_verified, or a sign-in session that
-- proved the inbox (GoTrue's admin createUser never marks the identity verified). A password on the account is
-- not refused, so an existing owner who signs in with a password still joins another studio. Existing memberships are
-- untouched; a refused link leaves the invitation pending. Ported from the reviewed private candidate (placeholder 0482),
-- with its password refusal replaced by the verified-identity check.
-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is applied)
-- Proved in tests/db/signup-guards-0535-0536.db.test.ts. HELD for Sam, never applied hosted.
begin;
set local lock_timeout = '5s';

do $migration$
declare
  v_function regprocedure := to_regprocedure('public.link_invited_membership(uuid,text,public.pending_invitations,text,timestamptz,text,timestamptz,text)');
  v_body text;
  v_definition text;
  v_anchor constant text := E'\nbegin\n  if p_invite.role = ''receptionist'' then';
  v_guard constant text := $guard$
begin
  perform 1
  from auth.users u
  where u.id = p_uid
    and lower(u.email) = lower(p_email)
    and u.email_confirmed_at is not null
    and (exists (select 1 from auth.identities i where i.user_id = u.id
      and lower(i.identity_data->>'email') = lower(u.email) and i.identity_data->>'email_verified' = 'true')
      or exists (select 1 from auth.sessions s join auth.mfa_amr_claims c on c.session_id = s.id where s.user_id = u.id
        and c.authentication_method in ('otp', 'magiclink', 'oauth', 'invite', 'email/signup', 'recovery', 'email_change')))
  for share of u;
  if not found then
    return jsonb_build_object('status', 'conflict', 'choose_studio', false);
  end if;

  if p_invite.role = 'receptionist' then$guard$;
begin
  select p.prosrc, pg_get_functiondef(p.oid)
  into v_body, v_definition
  from pg_proc p
  where p.oid = v_function and p.prosecdef;
  if v_body is null or md5(v_body) not in (
    'a7d5c0d8a0af5fabf6a70dee0097f215', '13435eb871aaadbbbeee0b6ed1ec649b'
  ) or length(v_body) - length(replace(v_body, v_anchor, '')) <> length(v_anchor) then
    raise exception '0535: invitation authority differs from the reviewed implementations' using errcode = '23514';
  end if;
  execute replace(v_definition, v_anchor, v_guard);
end;
$migration$;

commit;
