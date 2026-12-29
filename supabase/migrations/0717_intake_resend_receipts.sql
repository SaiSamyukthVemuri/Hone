-- ORDER: apply this BEFORE the application change ships
-- Requires the private schema from 0716.
begin;
set local lock_timeout = '5s';

create table action_replay_internal.intake_resends (
  studio_id uuid not null references public.studios(id) on delete cascade,
  actor_id uuid not null,
  request_id uuid not null,
  client_id uuid not null,
  intake_id uuid not null,
  issued_at timestamptz not null,
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  settled_at timestamptz,
  primary key (studio_id, actor_id, request_id)
);
alter table action_replay_internal.intake_resends enable row level security;
revoke all on table action_replay_internal.intake_resends from public, anon, authenticated, service_role;

-- Security: the server re-renders at the winning timestamp and compares the
-- full provider request digest before any send. No address or signed URL is stored.
create function public.reserve_intake_resend(
  p_studio_id uuid, p_actor_id uuid, p_request_id uuid, p_client_id uuid,
  p_intake_id uuid, p_issued_at timestamptz, p_payload_digest text
) returns jsonb language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_row action_replay_internal.intake_resends%rowtype;
begin
  if p_issued_at is null or abs(extract(epoch from (clock_timestamp() - p_issued_at))) > 300
     or not exists (select 1 from public.practitioners p
       where p.id = p_actor_id and p.studio_id = p_studio_id and p.active)
     or not exists (select 1 from public.client_intake_forms i
       where i.id = p_intake_id and i.studio_id = p_studio_id and i.client_id = p_client_id
         and i.status = 'in_progress' and i.deleted_at is null) then
    raise exception 'Intake unavailable' using errcode = '42501';
  end if;
  insert into action_replay_internal.intake_resends
    (studio_id, actor_id, request_id, client_id, intake_id, issued_at, payload_digest)
  values (p_studio_id, p_actor_id, p_request_id, p_client_id, p_intake_id, p_issued_at, p_payload_digest)
  on conflict do nothing;
  select r.* into strict v_row from action_replay_internal.intake_resends r
    where r.studio_id = p_studio_id and r.actor_id = p_actor_id and r.request_id = p_request_id;
  if v_row.client_id is distinct from p_client_id or v_row.intake_id is distinct from p_intake_id then
    raise exception 'Request already used' using errcode = 'HN409';
  end if;
  return jsonb_build_object('issued_at', v_row.issued_at, 'digest', v_row.payload_digest,
    'settled', v_row.settled_at is not null, 'expired', v_row.issued_at <= clock_timestamp() - interval '20 hours');
end;
$$;
revoke all on function public.reserve_intake_resend(uuid,uuid,uuid,uuid,uuid,timestamptz,text) from public, anon, authenticated, service_role;
grant execute on function public.reserve_intake_resend(uuid,uuid,uuid,uuid,uuid,timestamptz,text) to service_role;

-- Record a confirmed provider acceptance even if the client just submitted.
-- Late settlement must never move a more recent link timestamp backwards.
create function public.settle_intake_resend(
  p_studio_id uuid, p_actor_id uuid, p_request_id uuid, p_client_id uuid,
  p_intake_id uuid, p_payload_digest text
) returns boolean language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_row action_replay_internal.intake_resends%rowtype;
begin
  select r.* into v_row from action_replay_internal.intake_resends r
    where r.studio_id = p_studio_id and r.actor_id = p_actor_id and r.request_id = p_request_id
      and r.client_id = p_client_id and r.intake_id = p_intake_id and r.payload_digest = p_payload_digest
    for update;
  if not found then return false; end if;
  if v_row.settled_at is not null then return true; end if;
  update public.client_intake_forms i
    set intake_link_send_count = i.intake_link_send_count + 1,
        intake_link_last_sent_at = greatest(i.intake_link_last_sent_at, v_row.issued_at),
        intake_link_expires_at = greatest(i.intake_link_expires_at, v_row.issued_at + interval '336 hours')
    where i.id = p_intake_id and i.studio_id = p_studio_id and i.client_id = p_client_id
      and i.deleted_at is null;
  if not found then return false; end if;
  update action_replay_internal.intake_resends r set settled_at = clock_timestamp()
    where r.studio_id = p_studio_id and r.actor_id = p_actor_id and r.request_id = p_request_id;
  return true;
end;
$$;
revoke all on function public.settle_intake_resend(uuid,uuid,uuid,uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.settle_intake_resend(uuid,uuid,uuid,uuid,uuid,text) to service_role;
commit;
