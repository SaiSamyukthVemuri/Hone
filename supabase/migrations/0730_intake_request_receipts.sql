-- ORDER: apply this BEFORE the application change ships
-- Require 0716. One staff request creates one intake. Assisted starts from
-- different devices share an open form, including when both first saw none.
begin;
set local lock_timeout = '5s';

create table action_replay_internal.intake_requests (
  studio_id uuid not null references public.studios(id) on delete cascade,
  actor_id uuid not null,
  request_id uuid not null,
  client_id uuid not null,
  assisted boolean not null,
  email_digest text,
  intake_id uuid not null,
  primary key (studio_id, actor_id, request_id)
);
alter table action_replay_internal.intake_requests enable row level security;
revoke all on action_replay_internal.intake_requests from public, anon, authenticated, service_role;

-- Security: the server derives actor and target from the session. Recheck
-- both before reading any receipt. Never return a submitted or removed form.
create function public.issue_staff_intake_once(
  p_studio_id uuid, p_actor_id uuid, p_client_id uuid, p_request_id uuid,
  p_assisted boolean, p_email_digest text
) returns jsonb language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  prior action_replay_internal.intake_requests%rowtype;
  target uuid;
  issued timestamptz;
begin
  if p_request_id is null or p_assisted is null
     or (p_email_digest is not null and (p_assisted or p_email_digest !~ '^[0-9a-f]{64}$'))
     or not exists (select 1 from public.practitioners p
       where p.id = p_actor_id and p.studio_id = p_studio_id and p.active) then
    raise exception 'Intake unavailable' using errcode = '42501';
  end if;
  perform 1 from public.clients c where c.id = p_client_id and c.studio_id = p_studio_id
    and c.archived_at is null for no key update;
  if not found then raise exception 'Intake unavailable' using errcode = '42501'; end if;

  select r.* into prior from action_replay_internal.intake_requests r
    where r.studio_id = p_studio_id and r.actor_id = p_actor_id and r.request_id = p_request_id;
  if found then
    if prior.client_id is distinct from p_client_id or prior.assisted is distinct from p_assisted
        or prior.email_digest is distinct from p_email_digest then
      raise exception 'Request already used' using errcode = 'HN409';
    end if;
    target := prior.intake_id;
  else
    if p_assisted then
      select i.id into target from public.client_intake_forms i
        where i.studio_id = p_studio_id and i.client_id = p_client_id
          and i.deleted_at is null and i.status = 'in_progress'
        order by i.created_at desc, i.id desc limit 1;
    end if;
    if target is null then
      issued := clock_timestamp();
      insert into public.client_intake_forms as i (
        studio_id, client_id, requested_at, requested_by, questionnaire_snapshot,
        intake_link_expires_at, intake_link_send_count
      ) values (
        p_studio_id, p_client_id, issued, p_actor_id, null,
        issued + interval '336 hours', case when p_email_digest is null then 1 else 0 end
      ) returning i.id into target;
    end if;
    insert into action_replay_internal.intake_requests
      (studio_id, actor_id, request_id, client_id, assisted, email_digest, intake_id)
      values (p_studio_id, p_actor_id, p_request_id, p_client_id, p_assisted, p_email_digest, target);
  end if;
  select coalesce(i.requested_at, i.created_at) into issued from public.client_intake_forms i
    where i.id = target and i.studio_id = p_studio_id and i.client_id = p_client_id
      and i.deleted_at is null and i.status = 'in_progress';
  if not found or (not p_assisted and issued <= clock_timestamp() - interval '336 hours') then
    raise exception 'Request no longer available' using errcode = 'HN409';
  end if;
  return jsonb_build_object('id', target, 'issued_at', issued);
end;
$$;
revoke all on function public.issue_staff_intake_once(uuid,uuid,uuid,uuid,boolean,text)
  from public, anon, authenticated, service_role;
grant execute on function public.issue_staff_intake_once(uuid,uuid,uuid,uuid,boolean,text) to service_role;
commit;
