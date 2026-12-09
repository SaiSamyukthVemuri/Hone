-- 0447 (HON-186). A pending invitation at one studio no longer blocks every other studio, and invitations expire.
--
-- * One pending invitation per (studio, email) instead of one per email across all studios.
-- * A pending invitation created more than 14 days before this migration is revoked first (operator decision, 9 Dec):
--   pending -> revoked is the final-status path 0441 allows, and the rule names no row, so it reads no client data.
-- * expires_at, default now() + 14 days (operator decision, 9 Dec). The rows still pending take the default at apply
--   time, so only an invitation younger than 14 days stays acceptable, for 14 days after this migration.
-- * status 'expired', final like accepted and revoked (extends 0441, HON-169).
-- * Acceptance by a chosen invitation: reconcile_my_pending_invitation(uuid) and admin_accept_pending_invitation(uuid,
--   uuid). The 0141 signatures stay for version skew; they now ignore expired rows and hand the single invitation to the
--   by-id form. The new parameter has no default, so a zero-argument call still resolves to exactly one function.
-- * my_pending_invitations(): the caller's unexpired pending invitations, for a chooser.
-- * expire_pending_invitations(): service-role sweeper, pending -> expired once expires_at has passed.
-- * The 0433 signup hook admits only an unexpired pending invitation.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.pending_invitations') is null then
    raise exception '0447: public.pending_invitations is missing' using errcode = 'check_violation';
  end if;
  if to_regclass('public.pending_invitations_email_pending_unique') is null then
    raise exception '0447: the 0007 per-email pending index is missing' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.pending_invitations'::regclass
                  and conname = 'pending_invitations_status_check' and contype = 'c') then
    raise exception '0447: pending_invitations_status_check is missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.pending_invitations_final_status_guard()') is null then
    raise exception '0447: 0441 (pending_invitations_final_status_guard) must be applied first' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.hone_before_user_created(jsonb)') is null then
    raise exception '0447: 0433 (hone_before_user_created) must be applied first' using errcode = 'check_violation';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public'
              and table_name = 'pending_invitations' and column_name = 'expires_at')
     or to_regprocedure('public.my_pending_invitations()') is not null
     or to_regprocedure('public.reconcile_my_pending_invitation(uuid)') is not null
     or to_regprocedure('public.admin_accept_pending_invitation(uuid,uuid)') is not null
     or to_regprocedure('public.expire_pending_invitations(uuid,text)') is not null then
    raise exception '0447: objects this migration creates already exist' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.pending_invitations drop constraint pending_invitations_status_check;
alter table public.pending_invitations add constraint pending_invitations_status_check
  check (status in ('pending', 'accepted', 'revoked', 'expired'));

update public.pending_invitations
  set status = 'revoked'
  where status = 'pending' and created_at < now() - interval '14 days';

alter table public.pending_invitations
  add column expires_at timestamptz not null default (now() + interval '14 days');

drop index public.pending_invitations_email_pending_unique;
create unique index pending_invitations_studio_email_pending_unique
  on public.pending_invitations (studio_id, lower(email)) where status = 'pending';
create index pending_invitations_email_pending_lookup
  on public.pending_invitations (lower(email)) where status = 'pending';

create or replace function public.pending_invitations_final_status_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if old.status in ('accepted', 'revoked', 'expired') and new.status is distinct from old.status then
    raise exception 'pending_invitations: the invitation is already %, which is final', old.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.pending_invitations_final_status_guard() from public, anon, authenticated, service_role;

create or replace function public.my_pending_invitation()
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_count int;
  v_invite public.pending_invitations%rowtype;
  v_studio public.studios%rowtype;
begin
  if v_uid is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  select email into v_email from auth.users where id = v_uid;
  if v_email is null then
    return jsonb_build_object('status', 'no_invitation');
  end if;
  select count(*) into v_count
  from public.pending_invitations
  where lower(email) = lower(v_email) and status = 'pending' and expires_at > now();
  if v_count = 0 then
    return jsonb_build_object('status', 'no_invitation');
  elsif v_count > 1 then
    return jsonb_build_object('status', 'ambiguous');
  end if;
  select * into v_invite
  from public.pending_invitations
  where lower(email) = lower(v_email) and status = 'pending' and expires_at > now();
  select * into v_studio from public.studios where id = v_invite.studio_id;
  if not found then
    return jsonb_build_object('status', 'no_invitation');
  end if;
  return jsonb_build_object(
    'status', 'ok', 'studio_name', v_studio.name, 'role', v_invite.role);
end;
$$;

create function public.my_pending_invitations()
returns jsonb
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
begin
  if v_uid is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  select email into v_email from auth.users where id = v_uid;
  if v_email is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', i.id, 'studio_name', s.name, 'role', i.role, 'expires_at', i.expires_at)
           order by i.created_at, i.id)
    from public.pending_invitations i
    join public.studios s on s.id = i.studio_id
    where lower(i.email) = lower(v_email) and i.status = 'pending' and i.expires_at > now()
  ), '[]'::jsonb);
end;
$$;

create function public.reconcile_my_pending_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_invite public.pending_invitations%rowtype;
  v_studio public.studios%rowtype;
  v_same public.practitioners%rowtype;
  v_conflict public.practitioners%rowtype;
  v_ev public.practitioners%rowtype;
  v_membership_count int;
begin
  if v_uid is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  select email into v_email from auth.users where id = v_uid;
  if v_email is null then
    raise exception 'no verified email for caller' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('hone:invite:' || lower(v_email))::bigint);
  select * into v_invite
  from public.pending_invitations
  where id = p_invitation_id and lower(email) = lower(v_email) and status = 'pending'
  for update;
  if not found then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  end if;
  if v_invite.expires_at <= now() then
    return jsonb_build_object('status', 'expired', 'choose_studio', false);
  end if;
  select * into v_studio from public.studios where id = v_invite.studio_id;
  if not found then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  end if;
  select * into v_same
  from public.practitioners
  where studio_id = v_invite.studio_id and user_id = v_uid
  limit 1;
  if found then
    if v_same.active then
      update public.pending_invitations
      set status = 'accepted', accepted_at = now() where id = v_invite.id;
      select count(*) into v_membership_count
      from public.practitioners where user_id = v_uid and active;
      return jsonb_build_object('status', 'already_linked',
        'choose_studio', v_membership_count > 1,
        'studio_name', v_studio.name, 'role', v_same.role);
    end if;
    return jsonb_build_object('status', 'acceptance_required', 'choose_studio', false,
      'studio_name', v_studio.name, 'role', v_invite.role);
  end if;
  select * into v_conflict
  from public.practitioners
  where studio_id = v_invite.studio_id
    and lower(email) = lower(v_email)
    and user_id is distinct from v_uid
    and active
  limit 1;
  if found then
    return jsonb_build_object('status', 'conflict', 'choose_studio', false);
  end if;
  select * into v_ev
  from public.practitioners
  where user_id = v_uid
    and terms_accepted_at is not null
    and terms_version = public.current_terms_version()
    and privacy_accepted_at is not null
    and privacy_version = public.current_privacy_version()
  order by terms_accepted_at desc, id
  limit 1;
  if not found then
    return jsonb_build_object('status', 'acceptance_required', 'choose_studio', false,
      'studio_name', v_studio.name, 'role', v_invite.role);
  end if;
  return public.link_invited_membership(
    v_uid, v_email, v_invite, v_studio.name,
    v_ev.terms_accepted_at, v_ev.terms_version,
    v_ev.privacy_accepted_at, v_ev.privacy_version);
end;
$$;

create or replace function public.reconcile_my_pending_invitation()
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_ids uuid[];
begin
  if v_uid is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;
  select email into v_email from auth.users where id = v_uid;
  if v_email is null then
    raise exception 'no verified email for caller' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('hone:invite:' || lower(v_email))::bigint);
  select array_agg(id) into v_ids
  from public.pending_invitations
  where lower(email) = lower(v_email) and status = 'pending' and expires_at > now();
  if v_ids is null then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  elsif cardinality(v_ids) > 1 then
    return jsonb_build_object('status', 'ambiguous', 'choose_studio', false);
  end if;
  return public.reconcile_my_pending_invitation(v_ids[1]);
end;
$$;

create function public.admin_accept_pending_invitation(p_user_id uuid, p_invitation_id uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_email text;
  v_invite public.pending_invitations%rowtype;
  v_studio public.studios%rowtype;
  v_same public.practitioners%rowtype;
  v_conflict public.practitioners%rowtype;
  v_now timestamptz := now();
  v_membership_count int;
begin
  if p_user_id is null then
    raise exception 'user id required' using errcode = '22004';
  end if;
  select email into v_email from auth.users where id = p_user_id;
  if v_email is null then
    raise exception 'no verified email for user' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('hone:invite:' || lower(v_email))::bigint);
  select * into v_invite
  from public.pending_invitations
  where id = p_invitation_id and lower(email) = lower(v_email) and status = 'pending'
  for update;
  if not found then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  end if;
  if v_invite.expires_at <= v_now then
    return jsonb_build_object('status', 'expired', 'choose_studio', false);
  end if;
  select * into v_studio from public.studios where id = v_invite.studio_id;
  if not found then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  end if;
  select * into v_same
  from public.practitioners
  where studio_id = v_invite.studio_id and user_id = p_user_id
  limit 1;
  if found and v_same.active then
    update public.pending_invitations
    set status = 'accepted', accepted_at = now() where id = v_invite.id;
    select count(*) into v_membership_count
    from public.practitioners where user_id = p_user_id and active;
    return jsonb_build_object('status', 'already_linked',
      'choose_studio', v_membership_count > 1,
      'studio_name', v_studio.name, 'role', v_same.role);
  end if;
  select * into v_conflict
  from public.practitioners
  where studio_id = v_invite.studio_id
    and lower(email) = lower(v_email)
    and user_id is distinct from p_user_id
    and active
  limit 1;
  if found then
    return jsonb_build_object('status', 'conflict', 'choose_studio', false);
  end if;
  return public.link_invited_membership(
    p_user_id, v_email, v_invite, v_studio.name,
    v_now, public.current_terms_version(),
    v_now, public.current_privacy_version());
end;
$$;

create or replace function public.admin_accept_pending_invitation(p_user_id uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_email text;
  v_ids uuid[];
begin
  if p_user_id is null then
    raise exception 'user id required' using errcode = '22004';
  end if;
  select email into v_email from auth.users where id = p_user_id;
  if v_email is null then
    raise exception 'no verified email for user' using errcode = '28000';
  end if;
  perform pg_advisory_xact_lock(hashtext('hone:invite:' || lower(v_email))::bigint);
  select array_agg(id) into v_ids
  from public.pending_invitations
  where lower(email) = lower(v_email) and status = 'pending' and expires_at > now();
  if v_ids is null then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  elsif cardinality(v_ids) > 1 then
    return jsonb_build_object('status', 'ambiguous', 'choose_studio', false);
  end if;
  return public.admin_accept_pending_invitation(p_user_id, v_ids[1]);
end;
$$;

create function public.expire_pending_invitations(p_studio_id uuid default null, p_email text default null)
returns integer
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_count integer;
begin
  update public.pending_invitations
  set status = 'expired'
  where status = 'pending'
    and expires_at <= now()
    and (p_studio_id is null or studio_id = p_studio_id)
    and (p_email is null or lower(email) = lower(btrim(p_email)));
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.hone_before_user_created(event jsonb)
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
     where lower(i.email) = v_email and i.status = 'pending' and i.expires_at > now()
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

revoke execute on function public.my_pending_invitations() from public;
revoke execute on function public.my_pending_invitations() from anon;
revoke execute on function public.my_pending_invitations() from authenticated;
revoke execute on function public.my_pending_invitations() from service_role;
grant execute on function public.my_pending_invitations() to authenticated;

revoke execute on function public.reconcile_my_pending_invitation(uuid) from public;
revoke execute on function public.reconcile_my_pending_invitation(uuid) from anon;
revoke execute on function public.reconcile_my_pending_invitation(uuid) from authenticated;
revoke execute on function public.reconcile_my_pending_invitation(uuid) from service_role;
grant execute on function public.reconcile_my_pending_invitation(uuid) to authenticated;

revoke execute on function public.admin_accept_pending_invitation(uuid, uuid) from public;
revoke execute on function public.admin_accept_pending_invitation(uuid, uuid) from anon;
revoke execute on function public.admin_accept_pending_invitation(uuid, uuid) from authenticated;
revoke execute on function public.admin_accept_pending_invitation(uuid, uuid) from service_role;
grant execute on function public.admin_accept_pending_invitation(uuid, uuid) to service_role;

revoke execute on function public.expire_pending_invitations(uuid, text) from public;
revoke execute on function public.expire_pending_invitations(uuid, text) from anon;
revoke execute on function public.expire_pending_invitations(uuid, text) from authenticated;
revoke execute on function public.expire_pending_invitations(uuid, text) from service_role;
grant execute on function public.expire_pending_invitations(uuid, text) to service_role;

commit;
