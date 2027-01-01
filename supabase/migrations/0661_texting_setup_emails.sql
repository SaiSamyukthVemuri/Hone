-- ORDER: apply this BEFORE the application change ships
-- 0661 HON-93: texting starts without a person at Hone. A quick look for numbers that wait, and the emails to the owner.
--
-- WHO. Only a studio made after this file was applied. The studios that exist now are written down once in studios_made_before, and none of
-- them is ever picked here. studios.created_at is not asked: an owner can change it through the API. 0662 and 0663 ask the same function.
--
-- THE QUICK LOOK. studio_sms_waiting_sweep_batch hands out one studio whose own number waits for Twilio's answer, at most every nine minutes
-- each. It only hands out: the answer is recorded and the number activated by the same functions as before (0217, 0458, 0463).
--
-- THE EMAILS. "ready" and "needs_changes" repeat the owner's newest notice in Hone, once. "reminder" goes out one, three and seven days after
-- the owner's part opened: since the studio began, or since the owner was told that Twilio asks for a correction. A US studio sets up a number
-- of its own; a Canadian one asks for Hone's shared number, and its part is done once it asked. The correction notice is written once
-- per decision, while the registration's own time moves with every read. A refusal
-- that only Hone can correct has another title and is never the owner's part. A reminder whose part is done, whose studio is
-- paused by an operator, or whose owner stopped them, is not picked. A missed reminder is not sent late together with the next one.
-- Sending is at least once with one delivery key each: a try without an answer is repeated with the same key for 23 hours, then given up.
--
-- LOCKS: none on a table that exists, apart from the brief lock a foreign key needs on studios.
begin;
set local lock_timeout = '5s';

create table public.studios_made_before (
  moment    text not null check (moment in ('texting_release', 'canada_opening')),
  studio_id uuid not null references public.studios(id) on delete cascade,
  primary key (moment, studio_id)
);
comment on table public.studios_made_before is
  'HON-93 (0661): the studios that existed at a moment, written down once and never added to. texting_release: when 0661 was applied. canada_opening: when the shared number was first opened (0663).';
-- The foreign key above holds a lock on studios until the commit, so no studio is being made while this list is written.
insert into public.studios_made_before (moment, studio_id) select 'texting_release', s.id from public.studios s;

create function public.studio_made_after(p_studio uuid, p_moment text) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from public.studios s where s.id = p_studio)
     and not exists (select 1 from public.studios_made_before b where b.moment = p_moment and b.studio_id = p_studio);
$$;
comment on function public.studio_made_after(uuid, text) is
  'HON-93 (0661): whether a studio was made after a moment of studios_made_before. Whoever asks makes sure that the moment has passed. No API role may run it.';

create table public.studio_texting_emails (
  id              uuid primary key default gen_random_uuid(),
  studio_id       uuid not null references public.studios(id) on delete cascade,
  kind            text not null check (kind in ('ready', 'needs_changes', 'reminder', 'reminders_stopped')),
  about           text not null check (char_length(about) between 1 and 200),
  day             integer not null default 0 check (day in (0, 1, 3, 7)),
  recipient       text,
  status          text not null default 'sending' check (status in ('sending', 'sent', 'given_up', 'stopped')),
  attempts        integer not null default 1 check (attempts between 1 and 6),
  lease           uuid,
  lease_until     timestamptz,
  next_attempt_at timestamptz,
  created_at      timestamptz not null default pg_catalog.clock_timestamp(),
  sent_at         timestamptz,
  constraint studio_texting_emails_once unique (studio_id, kind, about, day),
  constraint studio_texting_emails_reminder_day check ((kind = 'reminder') = (day > 0)),
  constraint studio_texting_emails_stopped check ((kind = 'reminders_stopped') = (status = 'stopped')),
  constraint studio_texting_emails_sent check ((status = 'sent') = (sent_at is not null)),
  constraint studio_texting_emails_recipient check (kind = 'reminders_stopped' or recipient is not null)
);
comment on table public.studio_texting_emails is
  'HON-93 (0661): each email to a studio''s owner about setting up texts, once, and the owner''s stop of the reminders. Holds no text of the email and no client.';

alter table public.studios_made_before enable row level security;
alter table public.studio_texting_emails enable row level security;
revoke all on table public.studios_made_before from public, anon, authenticated, service_role;
revoke all on table public.studio_texting_emails from public, anon, authenticated, service_role;

create function public.studio_sms_waiting_sweep_batch(p_limit integer) returns table (studio_id uuid)
language sql volatile security definer set search_path = pg_catalog, pg_temp as $$
  with picked as (
    select s.studio_id
      from public.studio_sms_senders s
      join public.studio_sms_sender_registrations r on r.sender_id = s.id and r.phone_number = s.phone_number and r.kind = 'toll_free_verification'
      left join public.studio_sms_campaign_sweep_attempts a on a.studio_id = s.studio_id
     where s.status = 'awaiting_verification'
       -- 'approved' is a number whose activation failed once; it is tried again here and not left to the daily look.
       and (r.status in ('pending', 'approved') or (r.status = 'requires_information' and coalesce(
             (select max(n.created_at) from public.practitioner_notifications n
               where n.studio_id = s.studio_id and n.event_type = 'texting_needs_changes' and starts_with(n.dedupe_key, 'texting_needs_changes:' || s.id || ':')),
             r.updated_at) > pg_catalog.now() - interval '30 days'))
       and (a.attempted_at is null or a.attempted_at < pg_catalog.clock_timestamp() - interval '9 minutes')
     order by a.attempted_at asc nulls first, s.studio_id asc
     limit least(greatest(coalesce(p_limit, 0), 0), 100)
  )
  insert into public.studio_sms_campaign_sweep_attempts as t (studio_id, attempted_at)
  select p.studio_id, pg_catalog.clock_timestamp() from picked p
  on conflict (studio_id) do update set attempted_at = excluded.attempted_at
  returning t.studio_id;
$$;
comment on function public.studio_sms_waiting_sweep_batch(integer) is
  'HON-93 (0661): hands out studios whose own number waits for Twilio''s answer, each at most every nine minutes, with the stamp the daily look uses. Studio ids only; service_role only.';

create function public.studio_texting_emails_due(p_studio uuid, p_reminders text[])
returns table (studio_id uuid, kind text, about text, day integer, title text, body text)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  with who as (
    select s.id, s.created_at
      from public.studios s
     where (p_studio is null or s.id = p_studio) and public.studio_made_after(s.id, 'texting_release')
  ), newest as (
    select distinct on (n.studio_id) n.studio_id, n.event_type, n.dedupe_key, n.title, n.body, n.created_at
      from public.practitioner_notifications n join who w on w.id = n.studio_id
     where n.event_type in ('texting_ready', 'texting_needs_changes', 'texting_update') and n.dedupe_key is not null
     order by n.studio_id, n.created_at desc, n.id desc
  ), number as (
    select w.id as studio_id, w.created_at, s.id as sender_id, s.status, r.status as answer, r.provider_reference, r.missing_information
      from who w
      left join public.studio_sms_senders s on s.studio_id = w.id and s.status <> 'released'
      left join public.studio_sms_sender_registrations r on r.sender_id = s.id and r.phone_number = s.phone_number and r.kind = 'toll_free_verification'
  ), open_part as (
    select n.studio_id, 'setup'::text as about, n.created_at as since from number n
     where (n.sender_id is null or n.status in ('off', 'selecting')
            or (n.status = 'awaiting_verification' and (n.answer is null or (n.answer = 'pending' and n.provider_reference is null))))
       and not exists (select 1 from public.studio_sms_shared_number_requests q where q.studio_id = n.studio_id and q.status in ('awaiting_approval', 'approved'))
    union all
    select n.studio_id, 'correction:' || told.id, told.created_at from number n
      cross join lateral (
        select p.id, p.created_at, p.title from public.practitioner_notifications p
         where p.studio_id = n.studio_id and p.event_type = 'texting_needs_changes' and starts_with(p.dedupe_key, 'texting_needs_changes:' || n.sender_id || ':')
         order by p.created_at desc, p.id desc limit 1
      ) told
     where n.status = 'awaiting_verification' and n.answer = 'requires_information'
       and told.title = 'Texting needs changes' and n.missing_information !~ ' Closed\.$'
  )
  select n.studio_id, case n.event_type when 'texting_ready' then 'ready' else 'needs_changes' end, n.dedupe_key, 0, n.title, n.body
    from newest n
   where n.event_type in ('texting_ready', 'texting_needs_changes') and n.created_at > pg_catalog.now() - interval '2 days'
  union all
  select o.studio_id, 'reminder', o.about, d.day, null, null
    from open_part o
    join (values (1, 3), (3, 7), (7, 10)) d(day, until_day)
      on pg_catalog.now() >= o.since + pg_catalog.make_interval(days => d.day) and pg_catalog.now() < o.since + pg_catalog.make_interval(days => d.until_day)
   -- p_reminders names the countries whose set-up is open in this deployment. The studio's country is read now, not at sign-up.
   where exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = o.studio_id and j.payment_country = any (p_reminders))
     and not public.studio_sms_paused(o.studio_id)
     and not exists (select 1 from public.studio_texting_emails e where e.studio_id = o.studio_id and e.kind = 'reminders_stopped');
$$;
comment on function public.studio_texting_emails_due(uuid, text[]) is
  'HON-93 (0661): the emails about texting that would be right to send now, whether or not they went out. Read by the claim only.';

create function public.claim_studio_texting_email(p_studio uuid, p_reminders text[]) returns jsonb
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '5s' as $$
declare
  v_due   record;
  v_to    text;
  v_name  text;
  v_row   public.studio_texting_emails;
  v_lease uuid := gen_random_uuid();
begin
  -- One claim at a time, so two servers can never both open the same email.
  perform pg_advisory_xact_lock(hashtextextended('claim_studio_texting_email', 0));
  update public.studio_texting_emails e set status = 'given_up', lease = null, lease_until = null, next_attempt_at = null
   where e.status = 'sending' and (e.lease_until is null or e.lease_until < clock_timestamp())
     and (e.attempts >= 6 or e.created_at < now() - interval '23 hours');
  for v_due in
    select d.* from public.studio_texting_emails_due(p_studio, p_reminders) d
      left join public.studio_texting_emails e on e.studio_id = d.studio_id and e.kind = d.kind and e.about = d.about and e.day = d.day
     where e.id is null
        or (e.status = 'sending' and (e.lease_until is null or e.lease_until < clock_timestamp()) and (e.next_attempt_at is null or e.next_attempt_at <= clock_timestamp()))
     order by coalesce(e.attempts, 0), d.kind = 'reminder', d.studio_id
  loop
    select p.email into v_to from public.practitioners p
     where p.studio_id = v_due.studio_id and p.role = 'owner' and p.active and p.user_id is not null and p.email is not null
     order by p.created_at, p.id limit 1;
    continue when v_to is null;
    insert into public.studio_texting_emails as e (studio_id, kind, about, day, recipient, lease, lease_until, next_attempt_at)
    values (v_due.studio_id, v_due.kind, v_due.about, v_due.day, v_to, v_lease, clock_timestamp() + interval '10 minutes', clock_timestamp() + interval '10 minutes')
    on conflict (studio_id, kind, about, day) do update
      set attempts = e.attempts + 1, lease = excluded.lease, lease_until = excluded.lease_until,
          next_attempt_at = clock_timestamp() + make_interval(mins => least(10 * (2 ^ e.attempts)::integer, 240))
      -- A delivery key belongs to one address, so a changed address never gets a repeated try.
      where e.status = 'sending' and e.recipient = excluded.recipient
    returning * into v_row;
    if v_row.id is null then
      update public.studio_texting_emails e set status = 'given_up', lease = null, lease_until = null, next_attempt_at = null
       where e.studio_id = v_due.studio_id and e.kind = v_due.kind and e.about = v_due.about and e.day = v_due.day and e.status = 'sending';
      continue;
    end if;
    select s.name into v_name from public.studios s where s.id = v_due.studio_id;
    return jsonb_build_object('id', v_row.id, 'lease', v_lease, 'studio', v_due.studio_id, 'studio_name', v_name, 'kind', v_due.kind,
      'step', split_part(v_due.about, ':', 1), 'title', v_due.title, 'body', v_due.body, 'recipient', v_to);
  end loop;
  return null;
end;
$$;
comment on function public.claim_studio_texting_email(uuid, text[]) is
  'HON-93 (0661): the next email about texting to send, held for ten minutes, or null. The id is its delivery key.';

create function public.finish_studio_texting_email(p_id uuid, p_lease uuid, p_sent boolean) returns boolean
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
begin
  update public.studio_texting_emails e
     set status = case when p_sent then 'sent' else 'sending' end, sent_at = case when p_sent then clock_timestamp() end,
         lease = null, lease_until = null, next_attempt_at = case when p_sent then null else e.next_attempt_at end
   where e.id = p_id and e.lease = p_lease and e.status = 'sending' and p_sent is not null;
  return found;
end;
$$;

create function public.stop_studio_texting_reminders(p_studio uuid) returns void
language sql volatile security definer set search_path = pg_catalog, pg_temp as $$
  insert into public.studio_texting_emails (studio_id, kind, about, status) values (p_studio, 'reminders_stopped', 'owner', 'stopped')
  on conflict (studio_id, kind, about, day) do nothing;
$$;
comment on function public.stop_studio_texting_reminders(uuid) is 'HON-93 (0661): the owner wants no more reminders to set up texts. Called by the owner''s own page.';

create function public.studio_texting_reminders_state(p_studio uuid) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select case
    when not public.studio_made_after(p_studio, 'texting_release') then 'none'
    when exists (select 1 from public.studio_texting_emails e where e.studio_id = p_studio and e.kind = 'reminders_stopped') then 'stopped'
    else 'on' end;
$$;

revoke all on function public.studio_made_after(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.studio_sms_waiting_sweep_batch(integer) from public, anon, authenticated, service_role;
revoke all on function public.studio_texting_emails_due(uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function public.claim_studio_texting_email(uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function public.finish_studio_texting_email(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.stop_studio_texting_reminders(uuid) from public, anon, authenticated, service_role;
revoke all on function public.studio_texting_reminders_state(uuid) from public, anon, authenticated, service_role;
grant execute on function public.studio_sms_waiting_sweep_batch(integer) to service_role;
grant execute on function public.claim_studio_texting_email(uuid, text[]) to service_role;
grant execute on function public.finish_studio_texting_email(uuid, uuid, boolean) to service_role;
grant execute on function public.stop_studio_texting_reminders(uuid) to service_role;
grant execute on function public.studio_texting_reminders_state(uuid) to service_role;

do $$
declare
  v_fn   record;
  v_role text;
begin
  for v_fn in select * from (values
    ('public.studio_made_after(uuid, text)', false),
    ('public.studio_sms_waiting_sweep_batch(integer)', true),
    ('public.studio_texting_emails_due(uuid, text[])', false),
    ('public.claim_studio_texting_email(uuid, text[])', true),
    ('public.finish_studio_texting_email(uuid, uuid, boolean)', true),
    ('public.stop_studio_texting_reminders(uuid)', true),
    ('public.studio_texting_reminders_state(uuid)', true)
  ) f(signature, for_service) loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(v_role, v_fn.signature, 'execute') is distinct from (v_role = 'service_role' and v_fn.for_service) then
        raise exception '0661 self-check: % has the wrong right to run %', v_role, v_fn.signature using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(v_role, 'public.studios_made_before', 'select, insert, update, delete, truncate')
       or has_table_privilege(v_role, 'public.studio_texting_emails', 'select, insert, update, delete, truncate') then
      raise exception '0661 self-check: % holds a privilege on a texting email table', v_role using errcode = 'check_violation';
    end if;
  end loop;
end;
$$;

commit;
