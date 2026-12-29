-- ORDER: apply this BEFORE the application change ships
-- Reserve each owner command, or a member's own feed rotation, in the same
-- transaction as its effect. No raw tokens, labels or waitlist IDs are retained.
begin;
set local lock_timeout = '5s';

create schema action_replay_internal;
revoke all on schema action_replay_internal from public, anon, authenticated, service_role;
create table action_replay_internal.receipts (
  studio_id uuid not null references public.studios(id) on delete cascade,
  actor_id uuid not null,
  operation text not null,
  request_id uuid not null,
  payload_digest bytea not null,
  primary key (studio_id, actor_id, operation, request_id)
);
alter table action_replay_internal.receipts enable row level security;
revoke all on table action_replay_internal.receipts from public, anon, authenticated, service_role;

create function action_replay_internal.reserve(
  p_studio uuid, p_actor uuid, p_operation text, p_request uuid, p_payload jsonb
) returns boolean language plpgsql volatile security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  v_digest bytea := extensions.digest(p_payload::text, 'sha256');
  v_previous bytea;
begin
  insert into action_replay_internal.receipts (studio_id, actor_id, operation, request_id, payload_digest)
  values (p_studio, p_actor, p_operation, p_request, v_digest)
  on conflict do nothing;
  if found then return true; end if;
  select r.payload_digest into strict v_previous from action_replay_internal.receipts r
    where r.studio_id = p_studio and r.actor_id = p_actor
      and r.operation = p_operation and r.request_id = p_request;
  if v_previous is distinct from v_digest then
    raise exception 'Request already used' using errcode = 'HN409';
  end if;
  return false;
end;
$$;
revoke all on function action_replay_internal.reserve(uuid,uuid,text,uuid,jsonb) from public, anon, authenticated, service_role;

-- Security: the same owner check applies to a replay. The return set lists only
-- entries claimed by this call, so a replay (like an empty queue) returns none.
create function public.claim_new_client_waitlist_entries_once(
  p_studio_id uuid, p_actor_user_id uuid, p_count integer, p_request_id uuid
) returns table(result text, entry_id uuid)
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_code text;
  v_actor uuid;
  v_row record;
begin
  select r.code, r.practitioner_id into strict v_code, v_actor
    from public.new_client_waitlist_resolve_owner(p_studio_id, p_actor_user_id) r;
  if v_code <> 'ok' then return query select v_code, null::uuid; return; end if;
  if p_count is null or p_count not between 1 and 25 then
    return query select 'invalid_count'::text, null::uuid; return;
  end if;
  if not action_replay_internal.reserve(p_studio_id, v_actor, 'claim-next', p_request_id, to_jsonb(p_count)) then return; end if;
  for v_row in select * from public.claim_new_client_waitlist_entries(p_studio_id, p_actor_user_id, p_count) loop
    if v_row.result <> 'claimed' then raise exception 'Claim refused' using errcode = '42501'; end if;
    return query select v_row.result, v_row.entry_id;
  end loop;
end;
$$;
revoke all on function public.claim_new_client_waitlist_entries_once(uuid,uuid,integer,uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_new_client_waitlist_entries_once(uuid,uuid,integer,uuid) to service_role;

-- Security: server-only. Preserve the existing capacity lock, scope guards and
-- materialization. The derived horizon advances with the clock between retries.
create function public.create_recurring_break_rule_once(
  p_studio_id uuid, p_label text, p_days_of_week integer[], p_start_local_time time,
  p_end_local_time time, p_active boolean, p_created_by uuid, p_horizon_end date,
  p_practitioner_id uuid, p_request_id uuid
) returns text language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
begin
  if not exists (select 1 from public.practitioners p
      where p.studio_id = p_studio_id and p.id = p_created_by and p.active and p.role = 'owner') then
    raise exception 'Owner required' using errcode = '42501';
  end if;
  if not action_replay_internal.reserve(p_studio_id, p_created_by, 'recurring-break', p_request_id,
      jsonb_build_array(p_label, p_days_of_week, p_start_local_time, p_end_local_time, p_active, p_practitioner_id))
    then return 'replayed'; end if;
  perform public.create_recurring_break_rule_and_materialize(
    p_studio_id, p_label, p_days_of_week, p_start_local_time, p_end_local_time,
    p_active, p_created_by, p_horizon_end, p_practitioner_id);
  return 'created';
end;
$$;
revoke all on function public.create_recurring_break_rule_once(uuid,text,integer[],time,time,boolean,uuid,date,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.create_recurring_break_rule_once(uuid,text,integer[],time,time,boolean,uuid,date,uuid,uuid) to service_role;

-- Security: the database derives the active practitioner from auth.uid().
-- Each attempt generates a fresh server secret. Only the winning hash may
-- rotate the feed. A losing request cannot return its unusable secret.
create function public.rotate_own_calendar_feed_token_once(
  p_studio_id uuid, p_token_hash text, p_request_id uuid
) returns uuid language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_actor uuid := public.own_practitioner_in_studio(p_studio_id);
  v_rotated uuid;
begin
  if v_actor is null or p_token_hash is null then return null; end if;
  if not action_replay_internal.reserve(p_studio_id, v_actor, 'rotate-feed', p_request_id, '[]'::jsonb)
    then return null; end if;
  v_rotated := public.set_own_calendar_feed_token_hash(p_studio_id, p_token_hash);
  if v_rotated is distinct from v_actor then raise exception 'Inactive account' using errcode = '42501'; end if;
  return v_rotated;
end;
$$;
revoke all on function public.rotate_own_calendar_feed_token_once(uuid,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.rotate_own_calendar_feed_token_once(uuid,text,uuid) to authenticated;
create function public.create_studio_tax_once(
  p_studio_id uuid, p_label text, p_rate_milli_pct integer, p_effective_from date, p_rate_confirmed boolean, p_request_id uuid
) returns table(result text) language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  actor uuid := public.session_actor_practitioner(p_studio_id);
  outcome text;
begin
  if actor is null or public.is_studio_owner(p_studio_id) is not true then
    return query select 'not_owner'::text; return;
  end if;
  if p_rate_confirmed is not true then
    return query select 'not_confirmed'::text; return;
  end if;
  if not action_replay_internal.reserve(p_studio_id, actor, 'create-tax', p_request_id,
    jsonb_build_array(btrim(p_label), p_rate_milli_pct, p_effective_from)) then
    return query select 'created'::text; return;
  end if;
  select r.result into strict outcome from public.create_studio_tax(
    p_studio_id, p_label, p_rate_milli_pct, p_effective_from, p_rate_confirmed
  ) r;
  if outcome is distinct from 'created' then raise exception 'Tax not created' using errcode = '23514'; end if;
  return query select outcome;
end;
$$;
revoke all on function public.create_studio_tax_once(uuid,text,integer,date,boolean,uuid) from public, anon, authenticated, service_role;
grant execute on function public.create_studio_tax_once(uuid,text,integer,date,boolean,uuid) to authenticated;
commit;
