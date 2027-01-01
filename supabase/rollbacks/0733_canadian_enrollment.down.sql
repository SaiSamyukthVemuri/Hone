-- 0733 rollback. Restore the exact 0660/0663 behavior only before policy use.
-- Reverting after configuration could enable automatic enrollment or erase approved scope.
begin;
set local lock_timeout = '5s';

do $$
begin
  perform 1 from public.shared_texting_switch where only_row and enrollment_mode = 'legacy' for update;
  if not found or exists (select from public.canadian_texting_cohort) then
    raise exception '0733 enrollment configured, preserve scope and owner agreements' using errcode = '55000';
  end if;
end;
$$;

drop function public.enroll_canadian_texting(uuid,uuid,uuid,text,text,jsonb);
drop function public.canadian_enrollment_state(uuid);
drop function public.configure_canadian_enrollment(text,uuid[],uuid,uuid);

create or replace function public.shared_texting_state_if(p_studio_id uuid, p_open boolean)
returns table (state text, by_itself boolean)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select case
           when j.payment_country is distinct from 'CA' then 'not_canadian'
           -- studios.hone_closed_at comes with 0632. Read through the row, so that this file also stands where 0632 is not applied.
           when to_jsonb(s) ->> 'hone_closed_at' is not null then 'studio_closed'
           when public.studio_sms_paused(s.id) then 'paused'
           when exists (select 1 from public.resolve_approved_studio_sms_sender(s.id)) then 'own_number'
           when not p_open then 'not_open'
           when not public.studio_has_running_plan(s.id) then 'no_plan'
           when not n.is_new and g.studio_id is null then 'off'
           else 'on'
         end,
         j.payment_country is not distinct from 'CA' and (n.is_new or g.studio_id is not null)
    from public.studios s
   cross join public.shared_texting_switch w
   cross join lateral (select w.first_opened_at is not null and public.studio_made_after(s.id, 'canada_opening') as is_new) n
    left join public.studio_payment_jurisdictions j on j.studio_id = s.id
    left join public.studio_shared_texting_agreements g on g.studio_id = s.id
   where s.id = p_studio_id;
$$;

create or replace function public.start_texts_of_new_canadian_studio()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update public.studios s
     set send_confirmation_sms = true, send_24h_sms_reminders = true
    from public.shared_texting_switch w
   where s.id = new.studio_id and w.first_opened_at is not null and public.studio_made_after(s.id, 'canada_opening');
  return null;
end;
$$;

create or replace function public.turn_on_shared_texting(p_studio_id uuid, p_owner_user_id uuid, p_version text, p_words text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_state text;
begin
  if p_studio_id is null or p_owner_user_id is null or p_version is null or p_words is null then
    return 'invalid_input';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('studio_shared_texting:' || p_studio_id::text, 0));
  if not exists (
    select 1 from public.practitioners p
     where p.studio_id = p_studio_id and p.user_id = p_owner_user_id and p.active = true and p.role = 'owner'
  ) then
    return 'not_owner';
  end if;
  select r.state into v_state from public.shared_texting_state(p_studio_id) r;
  if v_state is distinct from 'off' then
    return coalesce(v_state, 'invalid_input');
  end if;
  insert into public.studio_shared_texting_agreements (studio_id, agreed_by, version, words)
  values (p_studio_id, p_owner_user_id, p_version, p_words);
  update public.studios s set send_confirmation_sms = true, send_24h_sms_reminders = true where s.id = p_studio_id;
  return 'turned_on';
end;
$$;

create or replace function public.set_shared_texting_open(p_open boolean, p_expected_studios integer, p_changed_by text)
returns table (result text, studios integer)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_switch public.shared_texting_switch%rowtype;
  v_count  integer;
begin
  if p_open is null or p_expected_studios is null or p_changed_by is null or char_length(p_changed_by) not between 3 and 100 then
    return query select 'invalid_input'::text, 0;
    return;
  end if;
  select w.* into strict v_switch from public.shared_texting_switch w for update;
  if p_open and v_switch.first_opened_at is null then
    -- No studio is made between the count, the list and the opening.
    lock table public.studios in share row exclusive mode;
  end if;
  v_count := public.shared_texting_count_if(true);
  if v_switch.is_open = p_open then
    return query select 'unchanged'::text, v_count;
    return;
  end if;
  -- The person decided on the number they saw. If it is another one now, they see it and decide again.
  if v_count <> p_expected_studios then
    return query select 'count_changed'::text, v_count;
    return;
  end if;
  if v_switch.first_opened_at is null then
    insert into public.studios_made_before (moment, studio_id) select 'canada_opening', s.id from public.studios s;
  end if;
  update public.shared_texting_switch w
     set is_open = p_open, first_opened_at = coalesce(w.first_opened_at, pg_catalog.clock_timestamp()),
         changed_at = pg_catalog.clock_timestamp(), changed_by = p_changed_by
   -- Calls through the API refuse an update that names no row.
   where w.only_row;
  return query select case when p_open then 'opened' else 'closed' end, v_count;
end;
$$;

create or replace function public.reserve_shared_texts(p_studio_id uuid, p_parts integer)
returns table (studio_id uuid, decision text, reached text[])
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_state record;
begin
  -- One studio's texts wait for each other here, so its last parts are never given out twice.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('studio_shared_texts:' || p_studio_id::text, 0));
  select s.* into strict v_state from public.shared_texting_limit_state(p_studio_id, p_parts) s;
  if v_state.decision = 'open' then
    insert into public.studio_shared_texting_days as d (studio_id, day, parts)
    values (p_studio_id, (now() at time zone 'UTC')::date, p_parts)
    on conflict on constraint studio_shared_texting_days_pkey do update set parts = d.parts + excluded.parts;
  end if;
  return query select v_state.studio_id, v_state.decision, v_state.reached;
end;
$$;

drop table public.canadian_texting_cohort;
alter table public.shared_texting_switch
  drop constraint canadian_enrollment_actor,
  drop column enrollment_mode,
  drop column enrollment_revision,
  drop column enrollment_changed_by,
  drop column enrollment_changed_at;

commit;
