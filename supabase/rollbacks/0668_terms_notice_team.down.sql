-- Way back of 0668: the email about new Terms goes to owners only again. No saved row changes, and an email that was sent stays noted.
begin;
set local lock_timeout = '5s';

create or replace function public.terms_notice_studios() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'name', s.name,
    'arrangement', (select a.arrangement from public.hone_studio_agreements a where a.studio_id = s.id and a.state = 'accepted'),
    'invited', exists (select 1 from public.pending_invitations i where i.studio_id = s.id and i.role = 'owner'
      and i.status = 'pending' and i.expires_at > now()),
    'owners', (select coalesce(jsonb_agg(jsonb_build_object(
        'user_id', u.id, 'email', u.email, 'active', p.active, 'confirmed', u.email_confirmed_at is not null,
        'accepted_on', public.terms_notice_accepted_on(u.id),
        'left_out', (select c.left_out from public.hone_terms_notice_choices c where c.user_id = u.id),
        'blocked', u.deleted_at is not null or coalesce(u.banned_until > now(), false),
        'first_name', case when lower(u.email) = lower(s.owner_email) then
          (select c.owner_first_name from public.hone_studio_accounts c where c.studio_id = s.id) end,
        'display_name', p.display_name) order by p.created_at, p.id), '[]'::jsonb)
      from public.practitioners p join auth.users u on u.id = p.user_id where p.studio_id = s.id and p.role = 'owner')
    ) order by s.name, s.id), '[]'::jsonb)
  from public.studios s;
$$;

create or replace function public.choose_terms_notice(p_users uuid[], p_left_out boolean, p_actor uuid, p_actor_email text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if p_left_out is null or coalesce(cardinality(p_users), 0) not between 1 and 50 then
    raise exception 'choose_terms_notice: 1 to 50 owners and a choice' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_users) as t(id) where not exists (
      select 1 from public.practitioners p where p.user_id = t.id and p.role = 'owner')) then
    return 'changed';
  end if;
  insert into public.hone_terms_notice_choices(user_id, left_out, decided_by, decided_by_email)
    select distinct t.id, p_left_out, p_actor, p_actor_email from unnest(p_users) as t(id) order by t.id
    on conflict (user_id) do update set left_out = excluded.left_out, decided_by = excluded.decided_by,
      decided_by_email = excluded.decided_by_email, decided_at = now();
  perform public.hone_commercial_audit(p_actor, p_actor_email, null, 'terms_notice', p_users[1]::text, 'terms_notice_choice',
    jsonb_build_object('left_out', p_left_out, 'owners', p_users));
  return 'saved';
end $$;

create or replace function public.queue_terms_notices(p_version text, p_messages jsonb, p_actor uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  item record;
  made integer := 0;
  answer jsonb;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if p_version is null or p_version !~ '^\d{4}-\d{2}-\d{2}$' or jsonb_typeof(p_messages) is distinct from 'array'
     or jsonb_array_length(p_messages) not between 1 and 500 then
    raise exception 'queue_terms_notices: a version and 1 to 500 messages' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_messages) as t(v) where not exists (
      select 1 from public.practitioners p join auth.users u on u.id = p.user_id
       where p.studio_id = (t.v->>'studio_id')::uuid and u.id = (t.v->>'user_id')::uuid
         and p.role = 'owner' and p.active and u.email_confirmed_at is not null
         and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
         and lower(u.email) = lower(t.v->'payload'->>'to')
         and (public.terms_notice_accepted_on(u.id) < p_version::date
           or exists (select 1 from public.hone_terms_notice_choices c where c.user_id = u.id and not c.left_out))
         and not exists (select 1 from public.hone_studio_agreements a where a.studio_id = p.studio_id
           and a.state = 'accepted' and a.arrangement = 'internal')))
     or exists (select 1 from jsonb_array_elements(p_messages) as t(v)
       join auth.users u on u.id = (t.v->>'user_id')::uuid
         or public.terms_notice_mailbox(u.email) = public.terms_notice_mailbox(t.v->'payload'->>'to')
       join public.hone_terms_notice_choices c on c.user_id = u.id and c.left_out
       where exists (select 1 from public.practitioners p where p.user_id = u.id and p.role = 'owner'))
     or exists (select 1 from jsonb_array_elements(p_messages) as t(v) join public.hone_studio_messages m
       on m.kind = 'terms_notice' and m.terms_version <> p_version and m.state in ('sending', 'sent', 'delivered', 'uncertain')
         and (m.terms_user_id = (t.v->>'user_id')::uuid
           or public.terms_notice_mailbox(m.recipient) = public.terms_notice_mailbox(t.v->'payload'->>'to'))
       where (t.v->>'again') is distinct from 'true') then
    return jsonb_build_object('status', 'changed');
  end if;
  -- In one order for everybody, so two operators at once wait for each other and never lock each other out.
  for item in select (t.v->>'studio_id')::uuid as studio_id, (t.v->>'user_id')::uuid as user_id, t.v->'payload' as payload
      from jsonb_array_elements(p_messages) as t(v) order by public.terms_notice_mailbox(t.v->'payload'->>'to') loop
    update public.hone_studio_messages m set state = 'failed', settled_at = now(), error_code = 'replaced'
     where m.kind = 'terms_notice' and m.terms_version = p_version and m.state = 'pending' and m.payload <> item.payload
       and (m.terms_user_id = item.user_id
         or public.terms_notice_mailbox(m.recipient) = public.terms_notice_mailbox(item.payload->>'to'));
    insert into public.hone_studio_messages(studio_id, kind, terms_version, terms_user_id, recipient, payload, created_by,
        created_by_email)
      values (item.studio_id, 'terms_notice', p_version, item.user_id, item.payload->>'to', item.payload, p_actor, p_actor_email)
      on conflict do nothing;
    if found then made := made + 1; end if;
  end loop;
  select jsonb_agg(jsonb_build_object('id', m.id, 'state', m.state, 'same', m.payload = t.v->'payload') order by lower(m.recipient))
    into answer from jsonb_array_elements(p_messages) as t(v) join public.hone_studio_messages m
      on m.kind = 'terms_notice' and m.terms_version = p_version and m.error_code is distinct from 'replaced'
       and (m.terms_user_id = (t.v->>'user_id')::uuid
        or public.terms_notice_mailbox(m.recipient) = public.terms_notice_mailbox(t.v->'payload'->>'to'));
  perform public.hone_commercial_audit(p_actor, p_actor_email, null, 'terms_notice', p_version, 'terms_notice_queued',
    jsonb_build_object('chosen', jsonb_array_length(p_messages), 'queued', made));
  return jsonb_build_object('status', 'queued', 'messages', answer);
end $$;

create or replace function public.terms_notice_accepted_on(p_user uuid) returns date
language sql stable security definer set search_path = '' as $$
  select min((coalesce(p.terms_accepted_at, p.created_at) at time zone 'America/Toronto')::date)
    from public.practitioners p where p.user_id = p_user;
$$;

drop view public.terms_notice_people;
commit;
