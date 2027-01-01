-- 0733: Owner enrollment for the metered Canadian shared sender. Requires 0663.
-- ORDER: apply this BEFORE the application change ships
-- No configuration or enrollment at apply. With 0732, both reservation paths share the monthly lock.
-- ROLLBACK: supabase/rollbacks/0733_canadian_enrollment.down.sql, before configuration only.
begin;
set local lock_timeout = '5s';

alter table public.shared_texting_switch
  add column enrollment_mode text not null default 'legacy'
    check (enrollment_mode in ('legacy','controlled','general')),
  add column enrollment_revision uuid not null default pg_catalog.gen_random_uuid(),
  add column enrollment_changed_by uuid,
  add column enrollment_changed_at timestamptz,
  add constraint canadian_enrollment_actor check (
    (enrollment_mode = 'legacy' and enrollment_changed_by is null and enrollment_changed_at is null)
    or (enrollment_mode <> 'legacy' and enrollment_changed_by is not null and enrollment_changed_at is not null)
  );

-- Inherited rows preserve existing automatic use without manufacturing an owner agreement.
-- Other rows only admit a studio to the controlled offer. They never authorize a send.
create table public.canadian_texting_cohort (
  studio_id uuid primary key references public.studios(id) on delete cascade,
  inherited boolean not null
);
alter table public.canadian_texting_cohort enable row level security;
alter table public.canadian_texting_cohort force row level security;
revoke all on public.canadian_texting_cohort from public, anon, authenticated, service_role;
comment on table public.canadian_texting_cohort is
  '0733: prior use or admission to a controlled owner offer. No client data. Existing owner agreements remain in 0663.';

-- The existing master switch, count preview, admin overview and final reservation all use this rule.
create or replace function public.shared_texting_state_if(p_studio_id uuid, p_open boolean)
returns table (state text, by_itself boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case
           when j.payment_country is distinct from 'CA' or j.payment_currency is distinct from 'cad' then 'not_canadian'
           when to_jsonb(s) ->> 'hone_closed_at' is not null then 'studio_closed'
           when public.studio_sms_paused(s.id) then 'paused'
           when exists (select 1 from public.resolve_approved_studio_sms_sender(s.id)) then 'own_number'
           when w.enrollment_mode <> 'legacy' and public.studio_sms_shared_fallback_refused(s.id) then 'own_number'
           when p_open is not true then 'not_open'
           when w.enrollment_mode = 'controlled' and c.studio_id is null and g.studio_id is null then 'not_open'
           when public.studio_has_running_plan(s.id) is not true then 'no_plan'
           when authorized.can_text then 'on'
           else 'off'
         end,
         j.payment_country is not distinct from 'CA' and j.payment_currency is not distinct from 'cad' and authorized.can_text
    from public.studios s
   cross join public.shared_texting_switch w
    left join public.studio_payment_jurisdictions j on j.studio_id = s.id
    left join public.studio_shared_texting_agreements g on g.studio_id = s.id
    left join public.canadian_texting_cohort c on c.studio_id = s.id
   cross join lateral (
     select g.studio_id is not null or case when w.enrollment_mode = 'legacy'
       then w.first_opened_at is not null and public.studio_made_after(s.id, 'canada_opening')
       else c.inherited is true end as can_text
   ) authorized
   where s.id = p_studio_id;
$$;

-- Operator only. Controlled admission comes first, even if its list is empty.
-- A stale approval cannot widen the list or implicitly move to general self-service.
create function public.configure_canadian_enrollment(
  p_mode text, p_studio_ids uuid[], p_expected_revision uuid, p_actor uuid
) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  w public.shared_texting_switch%rowtype;
  v_revision uuid;
begin
  if p_actor is null or p_expected_revision is null or p_mode is null or p_mode not in ('controlled','general')
     or p_studio_ids is null or array_ndims(p_studio_ids) > 1
     or (p_mode = 'general' and cardinality(p_studio_ids) <> 0) then
    return null;
  end if;
  -- Finish any concurrent country assignment and its 0663 trigger before taking the snapshot.
  lock table public.studio_payment_jurisdictions in share row exclusive mode;
  select s.* into strict w from public.shared_texting_switch s where s.only_row for update;
  if w.enrollment_revision <> p_expected_revision
     or (p_mode = 'general' and w.enrollment_mode <> 'controlled') then
    return null;
  end if;
  if (select count(*) from public.studio_payment_jurisdictions j
       where j.studio_id = any (p_studio_ids) and j.payment_country = 'CA' and j.payment_currency = 'cad')
       <> cardinality(p_studio_ids) then
    return null;
  end if;

  if w.enrollment_mode = 'legacy' then
    insert into public.canadian_texting_cohort(studio_id, inherited)
    select j.studio_id, true from public.studio_payment_jurisdictions j
      cross join lateral public.shared_texting_state(j.studio_id) r
     where j.payment_country = 'CA' and j.payment_currency = 'cad'
       and r.by_itself and (r.state = 'on' or exists (
         select 1 from public.studio_shared_texting_days d where d.studio_id = j.studio_id))
       and not exists (select 1 from public.studio_shared_texting_agreements g where g.studio_id = j.studio_id);
  end if;
  delete from public.canadian_texting_cohort where not inherited;
  insert into public.canadian_texting_cohort(studio_id, inherited)
  select id, false from unnest(p_studio_ids) selected(id)
  on conflict (studio_id) do nothing;
  update public.shared_texting_switch
     set enrollment_mode = p_mode, enrollment_revision = pg_catalog.gen_random_uuid(),
         enrollment_changed_by = p_actor, enrollment_changed_at = pg_catalog.clock_timestamp()
   where only_row returning enrollment_revision into v_revision;
  return v_revision;
end;
$$;
revoke all on function public.configure_canadian_enrollment(text,uuid[],uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.configure_canadian_enrollment(text,uuid[],uuid,uuid) to service_role;

-- The caller sees only its studio's answer. No cohort, billing or client details are returned.
create function public.canadian_enrollment_state(p_studio_id uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object('studio_id', p_studio_id, 'state', r.state,
                            'mode', w.enrollment_mode, 'revision', w.enrollment_revision)
    from public.shared_texting_switch w
   cross join lateral public.shared_texting_state_if(p_studio_id, w.is_open) r;
$$;
revoke all on function public.canadian_enrollment_state(uuid) from public, anon, authenticated, service_role;
grant execute on function public.canadian_enrollment_state(uuid) to service_role;

-- Check the exact switch snapshot after locking. v3 reproduces the opening defaults
-- only in legacy mode. Managed v2 never changes switches. Neither changes client consent.
create function public.enroll_canadian_texting(
  p_studio_id uuid, p_owner_user_id uuid, p_expected_revision uuid, p_version text, p_words text, p_expected_settings jsonb
) returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  w public.shared_texting_switch%rowtype;
  v_state text;
  v_settings jsonb;
begin
  if p_studio_id is null or p_owner_user_id is null or p_expected_revision is null
     or p_version is null or p_version not in ('shared_texting_agreement_v2', 'shared_texting_agreement_v3')
     or jsonb_typeof(p_expected_settings) is distinct from 'object'
     or p_words is null or p_words !~ '[^[:space:]]' or char_length(p_words) > 2000 then
    return 'invalid_input';
  end if;
  select s.* into strict w from public.shared_texting_switch s where s.only_row for share;
  if not w.is_open or (w.enrollment_mode = 'legacy') <> (p_version = 'shared_texting_agreement_v3') then
    return 'not_open';
  end if;
  if w.enrollment_revision <> p_expected_revision then return 'changed'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('studio_shared_texting:' || p_studio_id::text, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));
  perform 1 from public.practitioners p
   where p.studio_id = p_studio_id and p.user_id = p_owner_user_id and p.active and p.role = 'owner' for share;
  if not found then return 'not_owner'; end if;
  select r.state into v_state from public.shared_texting_state(p_studio_id) r;
  if v_state is distinct from 'off' then return coalesce(v_state, 'invalid_input'); end if;
  select jsonb_build_object('confirmation', s.send_confirmation_sms, 'day', s.send_24h_sms_reminders,
                            'hours', s.send_2h_sms_reminders, 'waitlist', s.send_waitlist_invitation_sms)
    into v_settings from public.studios s where s.id = p_studio_id for update;
  if not found or p_expected_settings is distinct from v_settings then return 'changed'; end if;
  insert into public.studio_shared_texting_agreements(studio_id, agreed_by, version, words)
    values (p_studio_id, p_owner_user_id, p_version, p_words);
  if w.enrollment_mode = 'legacy' then
    update public.studios set send_confirmation_sms = true, send_24h_sms_reminders = true where id = p_studio_id;
  end if;
  return 'turned_on';
end;
$$;
revoke all on function public.enroll_canadian_texting(uuid,uuid,uuid,text,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.enroll_canadian_texting(uuid,uuid,uuid,text,text,jsonb) to service_role;

-- Before configuration, keep the 0663 automatic defaults and owner button. Afterward only a bound offer can enroll.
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
   where s.id = new.studio_id and w.enrollment_mode = 'legacy' and w.first_opened_at is not null and public.studio_made_after(s.id, 'canada_opening');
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
  perform 1 from public.shared_texting_switch w where w.only_row and w.enrollment_mode = 'legacy' for share;
  if not found then return 'not_open'; end if;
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

-- Closing and reopening invalidate outstanding owner offers and operator decisions.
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
     set is_open = p_open, enrollment_revision = pg_catalog.gen_random_uuid(),
         first_opened_at = coalesce(w.first_opened_at, pg_catalog.clock_timestamp()),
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
  v_mode text;
begin
  select w.enrollment_mode into strict v_mode from public.shared_texting_switch w where w.only_row for share;
  if v_mode <> 'legacy' then
    -- The limit read after the lock must see the preceding reservation, even for a different studio.
    if current_setting('transaction_isolation') <> 'read committed' then
      return query select p_studio_id, 'not_on'::text, '{}'::text[];
      return;
    end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('texting_all_month', 0));
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));
  end if;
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

commit;
