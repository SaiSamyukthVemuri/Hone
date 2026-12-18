-- ORDER: apply this BEFORE the application change ships
-- ===========================================================================
-- 0405: A FRONT DESK SEAT GRANT IS IDEMPOTENT ON AN EXACT OPERATION KEY (#1820 review, HON-44 / HON-88)
-- ===========================================================================
--
-- THE DEFECT. 0390's admin_grant_front_desk_seats serializes inserts for one studio with an advisory lock but never asks whether this same request already
-- ran. Two overlapping submissions of one grant (a double click, a retry after a slow response, a replayed post) both reach the insert one after the other
-- and the studio receives twice the capacity the admin granted. The application's own pre-check reads first and inserts later, so it cannot close the gap.
-- 0390 is APPLIED and frozen, so this is a new migration.
--
-- WHAT IT CHANGES.
--   1. studio_front_desk_seats.operation_key (uuid, nullable) and a UNIQUE index on (studio_id, operation_key) where the key is not null. The admin page
--      makes one key for each form it renders; the key is stored on the grant it made.
--   2. admin_grant_front_desk_seats gains a last parameter, p_operation_key uuid default null. Under the studio's seat lock it looks the key up FIRST:
--        - key seen before for this studio and the SAME grant (seats, source, reason, expiry, admin): returns that grant's id, writes nothing, adds no
--          audit event, and so does not re-check the expiry or the other limits (a replay is an answer, not a new grant);
--        - key seen before with ANY different field: refused, SQLSTATE 23505, nothing written (a key names one grant, never two);
--        - key not seen: validates and inserts as 0390 did, storing the key.
--      There is NO time window. Two grants are merged only when they carry one key; two different intended grants always have two keys.
--      With no key (null) the command behaves exactly as 0390 did, so an existing caller that sends seven arguments still works.
--   3. studio_front_desk_seats_guard() also refuses an edit of operation_key (a grant is only ever revoked).
--
-- GRANTS. The function's parameter list changes, so the seven-argument function is DROPPED and the eight-argument function created. Its EXECUTE set is
-- restated exactly: revoked from public, anon, authenticated AND service_role by name, then granted to service_role only.
--
-- WHAT IT DOES NOT TOUCH. No row is written or rewritten by this migration (the new column is null on every existing grant), no seat is granted, no
-- studio is switched on, and no other function changes. Idempotency of revoke is unchanged (a second revoke already answers already_revoked).
-- ===========================================================================
begin;
set local lock_timeout = '5s';

alter table public.studio_front_desk_seats add column operation_key uuid;
create unique index studio_front_desk_seats_operation_key_idx on public.studio_front_desk_seats (studio_id, operation_key) where operation_key is not null;
comment on column public.studio_front_desk_seats.operation_key is
  '0405. The admin form''s one-per-render key. A grant made twice with the same key is one grant; a key reused for a different grant is refused. Null for grants made before 0405 and for key-less calls.';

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
     or new.expires_at is distinct from old.expires_at or new.operation_key is distinct from old.operation_key then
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

drop function public.admin_grant_front_desk_seats(uuid, integer, text, text, timestamptz, uuid, text);

create function public.admin_grant_front_desk_seats(
  p_studio_id     uuid,
  p_seats         integer,
  p_source        text,
  p_reason        text,
  p_expires_at    timestamptz,
  p_actor_user_id uuid,
  p_actor_email   text,
  p_operation_key uuid default null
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
  v_prev   public.studio_front_desk_seats%rowtype;
begin
  perform public.platform_rollout_check_actor(p_actor_user_id, p_actor_email);
  if p_studio_id is null or not exists (select 1 from public.studios s where s.id = p_studio_id) then
    raise exception 'front desk: unknown studio' using errcode = '23503';
  end if;

  -- One lock per studio, taken BEFORE the key is looked up, so a second call with the same key waits here until the first has committed and then sees its row.
  perform pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || p_studio_id::text, 0));
  if p_operation_key is not null then
    select * into v_prev from public.studio_front_desk_seats g where g.studio_id = p_studio_id and g.operation_key = p_operation_key;
    if found then
      if v_prev.seats = p_seats and v_prev.source = p_source and v_prev.reason = btrim(p_reason)
         and v_prev.expires_at is not distinct from p_expires_at and v_prev.granted_by_admin = btrim(p_actor_email) then
        return v_prev.id;
      end if;
      raise exception 'front desk: that operation key was already used for a different grant' using errcode = '23505';
    end if;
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

  v_before := public.front_desk_seat_limit(p_studio_id);
  insert into public.studio_front_desk_seats (studio_id, seats, source, reason, granted_by_admin, expires_at, operation_key)
  values (p_studio_id, p_seats, p_source, btrim(p_reason), btrim(p_actor_email), p_expires_at, p_operation_key)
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

revoke all privileges on function public.admin_grant_front_desk_seats(uuid, integer, text, text, timestamptz, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_grant_front_desk_seats(uuid, integer, text, text, timestamptz, uuid, text, uuid) to service_role;

-- Self-check: the end state is exactly what is claimed.
do $$
begin
  if (select count(*) from pg_proc where proname = 'admin_grant_front_desk_seats' and pronamespace = 'public'::regnamespace) <> 1 then
    raise exception '0405: expected exactly one admin_grant_front_desk_seats' using errcode = '55000';
  end if;
  if has_function_privilege('anon', 'public.admin_grant_front_desk_seats(uuid,integer,text,text,timestamptz,uuid,text,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.admin_grant_front_desk_seats(uuid,integer,text,text,timestamptz,uuid,text,uuid)', 'execute') then
    raise exception '0405: anon or authenticated can execute the grant command' using errcode = '55000';
  end if;
  if not has_function_privilege('service_role', 'public.admin_grant_front_desk_seats(uuid,integer,text,text,timestamptz,uuid,text,uuid)', 'execute') then
    raise exception '0405: service_role cannot execute the grant command' using errcode = '55000';
  end if;
  if exists (select 1 from pg_proc p, aclexplode(p.proacl) a
              where p.oid = 'public.admin_grant_front_desk_seats(uuid,integer,text,text,timestamptz,uuid,text,uuid)'::regprocedure and a.grantee = 0) then
    raise exception '0405: public can execute the grant command' using errcode = '55000';
  end if;
end;
$$;

commit;
