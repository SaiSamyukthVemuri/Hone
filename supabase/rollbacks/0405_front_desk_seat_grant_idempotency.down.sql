-- 0405 DOWN: restore 0390's seven-argument grant command and its guard, and remove the operation key.
-- REFUSES (55000, changing nothing) while any grant carries an operation key (dropping the column would erase what made a replay idempotent), and unless
-- the eight-argument grant command is still the one 0405 created.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.admin_grant_front_desk_seats(uuid,integer,text,text,timestamptz,uuid,text,uuid)') is null then
    raise exception '0405 down: the eight-argument grant command is not present; refusing' using errcode = '55000';
  end if;
  if exists (select 1 from public.studio_front_desk_seats where operation_key is not null) then
    raise exception '0405 down: grants carry an operation key; refusing' using errcode = '55000';
  end if;
end;
$$;

drop function public.admin_grant_front_desk_seats(uuid, integer, text, text, timestamptz, uuid, text, uuid);

create function public.admin_grant_front_desk_seats(
  p_studio_id     uuid,
  p_seats         integer,
  p_source        text,
  p_reason        text,
  p_expires_at    timestamptz,
  p_actor_user_id uuid,
  p_actor_email   text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_id     uuid;
  v_before integer;
  v_after  integer;
  v_active integer;
begin
  perform public.platform_rollout_check_actor(p_actor_user_id, p_actor_email);
  if p_studio_id is null or not exists (select 1 from public.studios s where s.id = p_studio_id) then
    raise exception 'front desk: unknown studio' using errcode = '23503';
  end if;
  if p_seats is null or p_seats not between 1 and 50 then
    raise exception 'front desk: seats must be between 1 and 50' using errcode = '23514';
  end if;
  if p_source is null or p_source not in ('plan_included', 'custom_agreed', 'pilot') then
    raise exception 'front desk: unknown source' using errcode = '23514';
  end if;
  if p_reason is null or char_length(btrim(p_reason)) not between 1 and 500 then
    raise exception 'front desk: a reason of 1 to 500 characters is required' using errcode = '23514';
  end if;
  if p_expires_at is not null and p_expires_at <= now() then
    raise exception 'front desk: the expiry must be in the future' using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || p_studio_id::text, 0));
  v_before := public.front_desk_seat_limit(p_studio_id);
  insert into public.studio_front_desk_seats (studio_id, seats, source, reason, granted_by_admin, expires_at)
  values (p_studio_id, p_seats, p_source, btrim(p_reason), btrim(p_actor_email), p_expires_at)
  returning id into v_id;
  v_after := public.front_desk_seat_limit(p_studio_id);
  select count(*) into v_active from public.studio_receptionists sr where sr.studio_id = p_studio_id and sr.active;

  insert into public.admin_action_events (actor_user_id, actor_email, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata)
  values (p_actor_user_id, p_actor_email, 'admin', p_studio_id, 'front_desk_seats', v_id::text, 'front_desk_seats_granted', 'succeeded', 'admin',
          jsonb_build_object('studio_id', p_studio_id, 'seat_id', v_id, 'seats', p_seats, 'source', p_source,
                             'has_expiry', p_expires_at is not null, 'limit_before', v_before, 'limit_after', v_after,
                             'over_limit', greatest(0, v_active - v_after)));
  return v_id;
end;
$$;

create or replace function public.studio_front_desk_seats_guard()
returns trigger
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.id is distinct from old.id or new.studio_id is distinct from old.studio_id or new.seats is distinct from old.seats
     or new.source is distinct from old.source or new.reason is distinct from old.reason
     or new.granted_at is distinct from old.granted_at or new.granted_by_admin is distinct from old.granted_by_admin
     or new.expires_at is distinct from old.expires_at then
    raise exception 'studio_front_desk_seats: a grant is only ever revoked, never edited' using errcode = '23514';
  end if;
  if old.revoked_at is not null
     and (new.revoked_at is distinct from old.revoked_at or new.revoked_by_admin is distinct from old.revoked_by_admin
          or new.revoke_reason is distinct from old.revoke_reason) then
    raise exception 'studio_front_desk_seats: a revoked grant is final' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop index public.studio_front_desk_seats_operation_key_idx;
alter table public.studio_front_desk_seats drop column operation_key;

revoke all privileges on function public.admin_grant_front_desk_seats(uuid, integer, text, text, timestamptz, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.admin_grant_front_desk_seats(uuid, integer, text, text, timestamptz, uuid, text) to service_role;

commit;
