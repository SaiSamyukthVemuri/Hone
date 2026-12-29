-- ORDER: apply this BEFORE the application change ships
-- Keep the existing eight-argument command for the previous application.
-- A public lead has no authenticated actor. A random form nonce identifies
-- one intent. The normalized address and all other fields are bound to it.
begin;
set local lock_timeout = '5s';

create table action_replay_internal.demo_submissions (
  request_id uuid primary key,
  payload_digest bytea not null,
  lead_id uuid not null unique references public.demo_requests(id) on delete cascade
);
alter table action_replay_internal.demo_submissions enable row level security;
revoke all on action_replay_internal.demo_submissions from public, anon, authenticated, service_role;

-- Security: only the server can invoke this after public validation and rate
-- limiting. A replay returns no identifiers and never schedules a second send.
create function public.record_platform_demo_request(
  p_name text, p_email text, p_practice_name text, p_location text,
  p_practice_type text, p_practitioner_count text, p_current_tool text, p_notes text,
  p_request_id uuid
) returns table(result text, lead_id uuid, alert_id uuid)
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  fingerprint bytea := extensions.digest(jsonb_build_array(
    p_name, p_email, p_practice_name, p_location, p_practice_type,
    p_practitioner_count, p_current_tool, p_notes
  )::text, 'sha256');
  previous bytea;
  receipt record;
begin
  if p_request_id is null then raise exception 'Missing submission' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('demo:' || p_request_id::text, 0));
  select s.payload_digest into previous from action_replay_internal.demo_submissions s
    where s.request_id = p_request_id;
  if found then
    if previous is distinct from fingerprint then
      raise exception 'Submission already used' using errcode = 'HN409';
    end if;
    return query select 'duplicate'::text, null::uuid, null::uuid;
    return;
  end if;
  select r.* into strict receipt from public.record_platform_demo_request(
    p_name, p_email, p_practice_name, p_location, p_practice_type, p_practitioner_count, p_current_tool, p_notes
  ) r;
  if receipt.result = 'recorded' then
    insert into action_replay_internal.demo_submissions (request_id, payload_digest, lead_id)
      values (p_request_id, fingerprint, receipt.lead_id);
  end if;
  return query select receipt.result, receipt.lead_id, receipt.alert_id;
end;
$$;
revoke all on function public.record_platform_demo_request(text,text,text,text,text,text,text,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.record_platform_demo_request(text,text,text,text,text,text,text,text,uuid) to service_role;
commit;
