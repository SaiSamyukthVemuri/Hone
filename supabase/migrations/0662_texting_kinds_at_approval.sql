-- ORDER: apply this BEFORE the application change ships
-- 0662 HON-93: the owner chooses during set-up which texts clients get, and the approval switches on exactly those.
--
-- WHO. Only a studio created after 0661 was applied, and only while its own number has never sent. No studio of today can have a row here,
-- so no switch of theirs can change.
--
-- WHEN. The step that makes the number active also switches on the chosen kinds, in the same transaction, once. It never switches one off.
-- Sending itself is unchanged: the client's agreement, STOP, the pause and the limits are checked for every text as before.
--
-- LOCKS: a brief SHARE ROW EXCLUSIVE lock on studio_sms_senders for the trigger, and the lock a foreign key needs on studios.
begin;
set local lock_timeout = '5s';

create table public.studio_text_choices (
  studio_id     uuid primary key references public.studios(id) on delete cascade,
  confirmations boolean not null,
  reminder_24h  boolean not null,
  reminder_2h   boolean not null,
  chosen_at     timestamptz not null default pg_catalog.clock_timestamp(),
  applied_at    timestamptz
);
comment on table public.studio_text_choices is
  'HON-93 (0662): the texts an owner chose during set-up. Switched on once, when the studio''s own number becomes active (applied_at).';
alter table public.studio_text_choices enable row level security;
revoke all on table public.studio_text_choices from public, anon, authenticated, service_role;

create function public.studio_text_choice_open(p_studio uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from public.studios s cross join public.texting_email_start t where s.id = p_studio and s.created_at >= t.starts_at)
     and not exists (select 1 from public.studio_sms_senders n where n.studio_id = p_studio and n.status in ('active', 'suspended'))
     and not exists (select 1 from public.studio_text_choices c where c.studio_id = p_studio and c.applied_at is not null);
$$;
comment on function public.studio_text_choice_open(uuid) is 'HON-93 (0662): whether this studio''s owner may still choose the texts that start at the approval. Read by the two functions below only.';

create function public.studio_text_choice(p_studio uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object('open', public.studio_text_choice_open(p_studio), 'chosen',
    (select jsonb_build_object('send_confirmation_sms', c.confirmations, 'send_24h_sms_reminders', c.reminder_24h, 'send_2h_sms_reminders', c.reminder_2h)
       from public.studio_text_choices c where c.studio_id = p_studio));
$$;
comment on function public.studio_text_choice(uuid) is 'HON-93 (0662): the owner''s choice of texts, for the owner''s own page.';

create function public.choose_studio_texts(p_studio uuid, p_confirmations boolean, p_reminder_24h boolean, p_reminder_2h boolean) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp set lock_timeout = '5s' as $$
begin
  -- The approval takes the same row before it reads the choice, so a choice is either switched on or refused, never lost.
  perform 1 from public.studios s where s.id = p_studio for no key update;
  if not public.studio_text_choice_open(p_studio) then
    return 'not_open';
  end if;
  insert into public.studio_text_choices as c (studio_id, confirmations, reminder_24h, reminder_2h)
  values (p_studio, p_confirmations, p_reminder_24h, p_reminder_2h)
  on conflict (studio_id) do update
    set confirmations = excluded.confirmations, reminder_24h = excluded.reminder_24h, reminder_2h = excluded.reminder_2h, chosen_at = excluded.chosen_at;
  return 'saved';
end;
$$;
comment on function public.choose_studio_texts(uuid, boolean, boolean, boolean) is
  'HON-93 (0662): records which texts start at the approval. Refused (not_open) for a studio of before 0661, or once its number has been active.';

create function public.switch_on_chosen_texts() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_choice public.studio_text_choices;
begin
  perform 1 from public.studios s where s.id = new.studio_id for no key update;
  update public.studio_text_choices c set applied_at = clock_timestamp()
   where c.studio_id = new.studio_id and c.applied_at is null
  returning * into v_choice;
  if found then
    update public.studios s
       set send_confirmation_sms  = s.send_confirmation_sms  or v_choice.confirmations,
           send_24h_sms_reminders = s.send_24h_sms_reminders or v_choice.reminder_24h,
           send_2h_sms_reminders  = s.send_2h_sms_reminders  or v_choice.reminder_2h
     where s.id = new.studio_id;
  end if;
  return null;
end;
$$;
comment on function public.switch_on_chosen_texts() is 'HON-93 (0662): trigger body, when a studio''s own number becomes active.';

create trigger studio_sms_senders_switch_on_chosen_texts
  after update of status on public.studio_sms_senders
  for each row when (new.status = 'active' and old.status is distinct from 'active')
  execute function public.switch_on_chosen_texts();

revoke all on function public.studio_text_choice_open(uuid) from public, anon, authenticated, service_role;
revoke all on function public.studio_text_choice(uuid) from public, anon, authenticated, service_role;
revoke all on function public.choose_studio_texts(uuid, boolean, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function public.switch_on_chosen_texts() from public, anon, authenticated, service_role;
grant execute on function public.studio_text_choice(uuid) to service_role;
grant execute on function public.choose_studio_texts(uuid, boolean, boolean, boolean) to service_role;

do $$
declare
  v_fn   record;
  v_role text;
begin
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    for v_fn in select * from (values
      ('public.studio_text_choice_open(uuid)', false),
      ('public.studio_text_choice(uuid)', true),
      ('public.choose_studio_texts(uuid, boolean, boolean, boolean)', true),
      ('public.switch_on_chosen_texts()', false)
    ) f(signature, for_service) loop
      if has_function_privilege(v_role, v_fn.signature, 'execute') is distinct from (v_role = 'service_role' and v_fn.for_service) then
        raise exception '0662 self-check: % has the wrong right to run %', v_role, v_fn.signature using errcode = 'check_violation';
      end if;
    end loop;
    if has_table_privilege(v_role, 'public.studio_text_choices', 'select, insert, update, delete, truncate') then
      raise exception '0662 self-check: % holds a privilege on studio_text_choices', v_role using errcode = 'check_violation';
    end if;
  end loop;
end;
$$;

commit;
