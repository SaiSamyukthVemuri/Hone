-- Rollback of 0447. Restores the 0441 guard, the 0141 acceptance bodies, the 0433 hook body and the 0007 per-email
-- pending index. Refuses while any email is pending at more than one studio: the operator revokes the extras first, the
-- rollback never picks one. Expired invitations become revoked, which is the closest earlier state.
-- The stale invitations 0447 revoked stay revoked: revoked is final under 0441, and this file cannot tell them apart.
-- Dropping expires_at would make an overdue invitation the sweeper never reached acceptable again under the restored
-- 0141 and 0433 bodies, so the first statement revokes every pending row whose expires_at has passed. Only invitations
-- still inside their 14 days stay pending, and only those count toward the two-studio refusal below.
begin;
set local lock_timeout = '5s';

update public.pending_invitations
  set status = 'revoked'
  where status = 'pending' and expires_at <= now();

do $$
begin
  if exists (select 1 from public.pending_invitations where status = 'pending'
              group by lower(email) having count(*) > 1) then
    raise exception '0447 rollback: an email is pending at more than one studio; revoke the extras first'
      using errcode = '55000';
  end if;
end;
$$;

drop function public.expire_pending_invitations(uuid, text);
drop function public.admin_accept_pending_invitation(uuid, uuid);
drop function public.reconcile_my_pending_invitation(uuid);
drop function public.my_pending_invitations();

create or replace function public.pending_invitations_final_status_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if old.status in ('accepted', 'revoked') and new.status is distinct from old.status then
    raise exception 'pending_invitations: the invitation is already %, which is final', old.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.pending_invitations_final_status_guard() from public, anon, authenticated, service_role;

update public.pending_invitations set status = 'revoked' where status = 'expired';

alter table public.pending_invitations drop constraint pending_invitations_status_check;
alter table public.pending_invitations add constraint pending_invitations_status_check
  check (status in ('pending', 'accepted', 'revoked'));

drop index public.pending_invitations_email_pending_lookup;
drop index public.pending_invitations_studio_email_pending_unique;
create unique index pending_invitations_email_pending_unique
  on public.pending_invitations (lower(email)) where status = 'pending';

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
  where lower(email) = lower(v_email) and status = 'pending';
  if v_count = 0 then
    return jsonb_build_object('status', 'no_invitation');
  elsif v_count > 1 then
    return jsonb_build_object('status', 'ambiguous');
  end if;

  select * into v_invite
  from public.pending_invitations
  where lower(email) = lower(v_email) and status = 'pending';
  select * into v_studio from public.studios where id = v_invite.studio_id;
  if not found then
    return jsonb_build_object('status', 'no_invitation');
  end if;
  return jsonb_build_object(
    'status', 'ok', 'studio_name', v_studio.name, 'role', v_invite.role);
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
  v_count int;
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

  select count(*) into v_count
  from public.pending_invitations
  where lower(email) = lower(v_email) and status = 'pending';
  if v_count = 0 then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  elsif v_count > 1 then
    return jsonb_build_object('status', 'ambiguous', 'choose_studio', false);
  end if;

  select * into v_invite
  from public.pending_invitations
  where lower(email) = lower(v_email) and status = 'pending'
  for update;

  select * into v_studio from public.studios where id = v_invite.studio_id;
  if not found then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  end if;

  -- Target-state resolution: (1) same-user row, (2) conflicting another-user row.
  select * into v_same
  from public.practitioners
  where studio_id = v_invite.studio_id and user_id = v_uid
  limit 1;
  if found then
    if v_same.active then
      -- Already an active member: accept the still-pending invite (idempotent).
      update public.pending_invitations
      set status = 'accepted', accepted_at = now() where id = v_invite.id;
      select count(*) into v_membership_count
      from public.practitioners where user_id = v_uid and active;
      return jsonb_build_object('status', 'already_linked',
        'choose_studio', v_membership_count > 1,
        'studio_name', v_studio.name, 'role', v_same.role);
    end if;
    -- Same-user INACTIVE target row -> reactivation needs explicit consent.
    -- (The safe-conflict guard against an ACTIVE another-user row is re-checked
    -- there, in admin_accept_pending_invitation, at the moment of reactivation.)
    return jsonb_build_object('status', 'acceptance_required', 'choose_studio', false,
      'studio_name', v_studio.name, 'role', v_invite.role);
  end if;

  -- Safe-conflict guard: a DIFFERENT user already holds an ACTIVE row under the
  -- invited email in this studio. Auto-linking would create a second active
  -- practitioner sharing one login email — refuse; operator cleanup required.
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

  -- No target membership. Reusable evidence = a SINGLE existing row for THIS
  -- user with BOTH current-version terms AND privacy accepted.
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

  -- Copy the four exact values (never now()).
  return public.link_invited_membership(
    v_uid, v_email, v_invite, v_studio.name,
    v_ev.terms_accepted_at, v_ev.terms_version,
    v_ev.privacy_accepted_at, v_ev.privacy_version);
end;
$$;

create or replace function public.admin_accept_pending_invitation(p_user_id uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_email text;
  v_count int;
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

  select count(*) into v_count
  from public.pending_invitations
  where lower(email) = lower(v_email) and status = 'pending';
  if v_count = 0 then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  elsif v_count > 1 then
    return jsonb_build_object('status', 'ambiguous', 'choose_studio', false);
  end if;

  select * into v_invite
  from public.pending_invitations
  where lower(email) = lower(v_email) and status = 'pending'
  for update;

  select * into v_studio from public.studios where id = v_invite.studio_id;
  if not found then
    return jsonb_build_object('status', 'no_invitation', 'choose_studio', false);
  end if;

  -- Resolution: (1) same-user row already active -> already_linked; (2) an
  -- ACTIVE another-user row under the invited email -> safe conflict; (3) same-
  -- user inactive row -> reactivate in place; (4) none -> insert.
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

  -- Safe-conflict guard (runs whether or not the caller has an inactive same-user
  -- row): if a DIFFERENT user already holds an ACTIVE practitioner row under the
  -- invited email in this studio, accepting would put TWO active practitioners on
  -- one login email. That is not a supported product state — refuse and require
  -- operator cleanup rather than silently reactivating/inserting a second row.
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

  -- Fresh, genuine acceptance: actual txn time + current versions. The linker
  -- reactivates the same-user inactive row in place, or inserts a new one.
  return public.link_invited_membership(
    p_user_id, v_email, v_invite, v_studio.name,
    v_now, public.current_terms_version(),
    v_now, public.current_privacy_version());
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

alter table public.pending_invitations drop column expires_at;

commit;
