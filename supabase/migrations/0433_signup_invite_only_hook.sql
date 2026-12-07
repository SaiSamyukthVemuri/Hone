-- Invite-only account creation at the auth service, with an explicit self-serve allowance.
--
-- The /login server action applies the invite-only rule to the sign-in links it sends. This function applies the
-- same rule wherever the auth service itself creates an account, once it is enabled as the "before user created"
-- hook in the hosted Auth settings (Authentication > Hooks). Nothing here enables it: an unconfigured hook is
-- never called, so this file changes no behaviour on its own.
--
-- Rule: an account may be created when (a) a pending invitation exists for exactly that address, or (b) paid
-- self-serve signup is open (auth_signup_policy.self_serve_open). (b) mirrors HONE_SELF_SERVE_CHECKOUT_ENABLED,
-- which the hook cannot read. The operator opens (b) before turning that flag on, and turns the flag off before
-- closing (b), so a buyer is never refused while the app offers signup. Admin-API user creation does not call
-- this hook.
--
-- Audit: flipping self_serve_open is one operator UPDATE of the one row; a trigger stamps updated_at and writes an
-- admin_action_events row (before, after, database role) in the same transaction.
--
-- Security: the function reads pending_invitations as its owner, so it is executable only by the auth service
-- role. Granted to anon or authenticated it would answer "is this address invited" for anyone.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.pending_invitations') is null then
    raise exception '0433: public.pending_invitations is missing' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    raise exception '0433: role supabase_auth_admin is missing' using errcode = 'check_violation';
  end if;
  if to_regclass('public.auth_signup_policy') is not null
     or to_regprocedure('public.hone_before_user_created(jsonb)') is not null then
    raise exception '0433: the signup policy objects already exist' using errcode = 'check_violation';
  end if;
end;
$$;

create table public.auth_signup_policy (
  id               smallint primary key default 1 check (id = 1),
  self_serve_open  boolean not null default false,
  updated_at       timestamptz not null default now()
);
insert into public.auth_signup_policy (id) values (1);

alter table public.auth_signup_policy enable row level security;
revoke all on public.auth_signup_policy from public, anon, authenticated, service_role;

create function public.hone_before_user_created(event jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_email text := lower(btrim(event #>> '{user,email}'));
begin
  if coalesce((select p.self_serve_open from public.auth_signup_policy p where p.id = 1), false) then
    return '{}'::jsonb;
  end if;
  if v_email is not null and v_email <> '' and exists (
    select 1 from public.pending_invitations i
     where lower(i.email) = v_email and i.status = 'pending'
  ) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403,
    'message', 'Signups not allowed for this instance'));
end;
$$;

revoke all on function public.hone_before_user_created(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.hone_before_user_created(jsonb) to supabase_auth_admin;
-- The auth service resolves the hook by its schema-qualified name, so it needs USAGE on public. Stock Supabase
-- already grants it; granting it here makes the hook's own file sufficient and is a no-op where it exists.
grant usage on schema public to supabase_auth_admin;

-- Every change to the one policy row is audited in the same transaction.
-- The flip is an operator SQL statement, so the database can name only the database role that ran it; the person and
-- the authorisation stay in the production apply record. Nothing here gives any API role a way to write the row.
create function public.auth_signup_policy_audit()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  new.updated_at := now();
  insert into public.admin_action_events (actor_role, target_type, target_id, action, outcome, source, metadata)
  values ('operator', 'auth_signup_policy', old.id::text, 'auth_signup_self_serve_changed', 'succeeded', 'sql',
          jsonb_build_object('before', old.self_serve_open, 'after', new.self_serve_open, 'db_role', session_user::text));
  return new;
end;
$$;

revoke all on function public.auth_signup_policy_audit() from public, anon, authenticated, service_role;

create trigger auth_signup_policy_audit
  before update on public.auth_signup_policy
  for each row execute function public.auth_signup_policy_audit();

commit;
