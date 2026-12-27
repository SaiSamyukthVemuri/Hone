-- ORDER: apply this BEFORE the application change ships
-- 0663 HON-93: a Canadian studio texts from Hone's shared number by itself (owner, 25 Dec 2026). Nobody asks and nobody approves.
--
-- ONE RULE, shared_texting_state, worked out again for each text and stored nowhere. A studio texts from the shared number while
--   its country is Canada, it is not closed, Hone has not paused its texts, it has no approved number of its own, Hone has opened
--   the shared number for Canada, and it has a plan: a subscription, or an arrangement it accepted, that has not run out.
-- So it ends by itself when a plan runs out, and an approved number of its own takes over with the next text, without two texts and
-- without a gap: until that approval the shared number goes on.
--
-- NEW AND EXISTING STUDIOS. The first opening writes down every studio that exists at that moment (0661's studios_made_before,
-- canada_opening) and is the only one that does. A studio made later starts by itself, with confirmations and 24-hour reminders on; made
-- while the number is closed again, it starts at the next opening. A studio on the list stays silent until its owner turns texts on; that
-- agreement is kept in studio_shared_texting_agreements. No owner can change on which side of the line a studio stands.
--
-- LIMITS. Each studio's parts are counted per GMT day under 0660's approved amounts, and all of them count in the total for all studios.
-- The studio that texted from this number before is on the operator's list, is not asked about here and is never counted or stopped.
--
-- 0576's requests stay as a record. Nothing reads them to decide who may text.
--
-- LOCKS: a brief one on studio_payment_jurisdictions for its trigger. The first opening holds one on studios while it writes the list.
-- Needs 0214, 0427, 0458, 0576, 0599, 0600, 0660 and 0661. Once 0632 is there, a studio that Hone closed stops too; without 0632 no
-- studio can be closed. Rollback: supabase/rollbacks/0663_shared_number_by_itself.down.sql.
-- Proved in tests/db/shared-number-by-itself-0663.db.test.ts.
begin;
set local lock_timeout = '5s';

create table public.shared_texting_switch (
  only_row        boolean primary key default true,
  is_open         boolean not null default false,
  first_opened_at timestamptz,
  changed_at      timestamptz,
  changed_by      text,
  constraint shared_texting_switch_only_row_check check (only_row),
  constraint shared_texting_switch_opened_check check (not is_open or first_opened_at is not null),
  constraint shared_texting_switch_changed_check check ((changed_at is null) = (changed_by is null) and (changed_by is null or char_length(changed_by) between 3 and 100))
);
comment on table public.shared_texting_switch is
  'HON-93 (0663): whether Canadian studios may text from Hone''s shared number, one row. first_opened_at never changes; the studios that existed then are in studios_made_before. Written only by set_shared_texting_open.';
insert into public.shared_texting_switch default values;

create table public.studio_shared_texting_agreements (
  studio_id uuid primary key references public.studios (id) on delete cascade,
  -- The auth user who agreed. No FK, so the evidence outlives a removed login.
  agreed_by uuid not null,
  agreed_at timestamptz not null default pg_catalog.clock_timestamp(),
  version   text not null,
  words     text not null,
  constraint studio_shared_texting_agreements_version_check check (version ~ '^shared_texting_agreement_v[0-9]{1,4}$'),
  constraint studio_shared_texting_agreements_words_check check (char_length(words) between 1 and 2000)
);
comment on table public.studio_shared_texting_agreements is
  'HON-93 (0663): the owner of a studio made before the shared number was opened turned its texts on, with the words shown. Written once by turn_on_shared_texting. Deleted only with its studio.';

create table public.studio_shared_texting_days (
  studio_id uuid not null references public.studios (id) on delete cascade,
  day       date not null,
  parts     integer not null,
  primary key (studio_id, day),
  constraint studio_shared_texting_days_parts_check check (parts > 0)
);
comment on table public.studio_shared_texting_days is
  'HON-93 (0663): message parts Hone set out to send for a studio from the shared number on each GMT day. Holds no phone and no text.';
create index studio_shared_texting_days_day_idx on public.studio_shared_texting_days (day);

alter table public.shared_texting_switch enable row level security;
alter table public.studio_shared_texting_agreements enable row level security;
alter table public.studio_shared_texting_days enable row level security;
revoke all on table public.shared_texting_switch, public.studio_shared_texting_agreements, public.studio_shared_texting_days
  from public, anon, authenticated, service_role;

-- The same instant at which new bookings and charts stop (0600, 0605): the end of a subscription, seven days after an unpaid invoice,
-- or the end of an arrangement. A studio with neither a subscription nor an accepted arrangement has no plan at all.
create function public.studio_has_running_plan(p_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  with subscription as (
    select min(x.at) as stops_at from (
      select a.canceled_at as at from public.hone_signup_attempts a where a.studio_id = p_studio_id and a.canceled_at is not null
      union all
      select i.failed_at + interval '168 hours' from public.hone_signup_attempts a
        join public.hone_renewal_invoices i on i.attempt_id = a.id
       where a.studio_id = p_studio_id and i.former_subscription is null and not i.paid and i.failed_at is not null and i.voided_at is null
    ) x
  ), plan as (
    select case when s.stops_at is null or not public.hone_subscription_decides(p_studio_id)
             then public.hone_free_access_stops_at(p_studio_id) else s.stops_at end as stops_at
      from subscription s
  )
  select (public.hone_studio_pays(p_studio_id)
          or exists (select 1 from public.hone_studio_agreements g where g.studio_id = p_studio_id and g.state = 'accepted'))
         and (p.stops_at is null or p.stops_at > now())
    from plan p;
$$;
comment on function public.studio_has_running_plan(uuid) is
  'HON-93 (0663): whether a studio has a subscription or an accepted arrangement that has not run out. No API role may run it.';

create function public.shared_texting_state_if(p_studio_id uuid, p_open boolean)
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
comment on function public.shared_texting_state_if(uuid, boolean) is
  'HON-93 (0663): the rule of shared_texting_state with the switch as given, so that the effect of the switch can be counted before it is used. No API role may run it.';

create function public.shared_texting_state(p_studio_id uuid)
returns table (state text, by_itself boolean)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select r.state, r.by_itself
    from public.shared_texting_switch w
   cross join lateral public.shared_texting_state_if(p_studio_id, w.is_open) r;
$$;
comment on function public.shared_texting_state(uuid) is
  'HON-93 (0663): THE rule for texting from Hone''s shared number, read by every sender: on, or why not: not_canadian, studio_closed, paused, own_number, not_open, no_plan, or off (an existing studio whose owner has not turned texts on). by_itself: the studio is one this rule may let text, now or once the reason ends. No row for an unknown studio. service_role only.';

create function public.turn_on_shared_texting(p_studio_id uuid, p_owner_user_id uuid, p_version text, p_words text)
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
comment on function public.turn_on_shared_texting(uuid, uuid, text, text) is
  'HON-93 (0663): the owner of an existing Canadian studio turns texts on: keeps the agreement and switches confirmations and 24-hour reminders on. Any state other than off is returned and nothing is written. service_role only.';

-- A new studio's texts are on from the start, also when it is made while the number is closed again. The studio exists before its country is
-- recorded, and one made before the first opening is left alone.
create function public.start_texts_of_new_canadian_studio()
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
create trigger start_texts_of_new_canadian_studio
  after insert on public.studio_payment_jurisdictions
  for each row when (new.payment_country = 'CA')
  execute function public.start_texts_of_new_canadian_studio();

-- How many studios text from the shared number if the switch stands as given: the rule says on and at least one kind of text is on.
create function public.shared_texting_count_if(p_open boolean)
returns integer
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select count(*)::integer
    from public.studio_payment_jurisdictions j
    join public.studios s on s.id = j.studio_id
   cross join lateral public.shared_texting_state_if(s.id, p_open) r
   where j.payment_country = 'CA' and r.state = 'on'
     and (s.send_confirmation_sms or s.send_24h_sms_reminders or s.send_2h_sms_reminders or s.send_waitlist_invitation_sms);
$$;
comment on function public.shared_texting_count_if(boolean) is
  'HON-93 (0663): how many studios text from the shared number with the switch as given. No API role may run it.';

create function public.set_shared_texting_open(p_open boolean, p_expected_studios integer, p_changed_by text)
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
comment on function public.set_shared_texting_open(boolean, integer, text) is
  'HON-93 (0663): opens or closes the shared number for all Canadian studios at once, if exactly p_expected_studios studios start or stop with it. Never touches the studio on the operator''s list. service_role only.';

create or replace function public.texting_month_estimates(p_month date)
returns table (account_sid text, reported_usd numeric, through date, parts bigint, estimated_usd numeric)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select a.account_sid, c.total_usd, c.through,
         coalesce(sum(d.parts), 0)::bigint,
         coalesce(c.total_usd, 0) + s.part_price_usd * coalesce(sum(d.parts) filter (where c.through is null or d.day > c.through), 0)
    from public.studio_twilio_accounts a
   cross join public.texting_limit_settings s
    left join public.studio_texting_costs c on c.account_sid = a.account_sid and c.month = p_month
    left join public.studio_texting_days d on d.account_sid = a.account_sid and d.day >= p_month and d.day < (p_month + interval '1 month')::date
   where a.account_sid is not null
   group by a.account_sid, c.total_usd, c.through, s.part_price_usd
  union all
  -- 0663: the studios on Hone's shared number have no account of their own; together they are one more line of the total.
  select null::text, null::numeric, null::date, coalesce(sum(d.parts), 0)::bigint, s.part_price_usd * coalesce(sum(d.parts), 0)
    from public.texting_limit_settings s
    left join public.studio_shared_texting_days d on d.day >= p_month and d.day < (p_month + interval '1 month')::date
   group by s.part_price_usd;
$$;

create or replace function public.texting_cost_overview(p_month date default null)
returns table (
  studio_id uuid, reference text, account_state text, month date, reported_through date, read_at timestamptz,
  messages_usd numeric, carrier_fees_usd numeric, numbers_usd numeric, total_usd numeric,
  parts bigint, parts_today integer, estimated_usd numeric, all_estimated_usd numeric,
  studio_month_alert_usd numeric, studio_month_stop_usd numeric, all_month_alert_usd numeric, all_month_stop_usd numeric,
  studio_day_parts integer, day_alert_percent integer)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  with m as (
    select date_trunc('month', coalesce(p_month, (now() at time zone 'UTC')::date))::date as month
  )
  select a.studio_id, a.reference, a.state, m.month, e.through, c.read_at,
         c.messages_usd, c.carrier_fees_usd, c.numbers_usd, c.total_usd,
         e.parts,
         coalesce((select d.parts from public.studio_texting_days d where d.account_sid = a.account_sid and d.day = (now() at time zone 'UTC')::date), 0),
         e.estimated_usd, (select sum(t.estimated_usd) from public.texting_month_estimates(m.month) t),
         s.studio_month_alert_usd, s.studio_month_stop_usd, s.all_month_alert_usd, s.all_month_stop_usd, s.studio_day_parts, s.day_alert_percent
    from m
   cross join public.texting_limit_settings s
   cross join lateral public.texting_month_estimates(m.month) e
    join public.studio_twilio_accounts a on a.account_sid = e.account_sid
    left join public.studio_texting_costs c on c.account_sid = a.account_sid and c.month = m.month
   order by e.estimated_usd desc, a.reference;
$$;

create function public.shared_texting_limit_state(p_studio_id uuid, p_parts integer default 1)
returns table (studio_id uuid, decision text, reached text[])
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_today   date := (now() at time zone 'UTC')::date;
  v_set     public.texting_limit_settings%rowtype;
  v_state   text;
  v_studio  numeric;
  v_all     numeric;
  v_day     integer;
  v_reached text[] := '{}';
begin
  if p_parts is null or p_parts < 1 then
    raise exception 'shared_texting_limit_state: a text has at least one part' using errcode = 'invalid_parameter_value';
  end if;
  select r.state into v_state from public.shared_texting_state(p_studio_id) r;
  if v_state is distinct from 'on' then
    return query select p_studio_id, 'not_on'::text, v_reached;
    return;
  end if;
  select s.* into strict v_set from public.texting_limit_settings s;
  select v_set.part_price_usd * (p_parts + coalesce(sum(d.parts), 0)), p_parts + coalesce(sum(d.parts) filter (where d.day = v_today), 0)
    into v_studio, v_day
    from public.studio_shared_texting_days d
   where d.studio_id = p_studio_id and d.day >= date_trunc('month', v_today)::date;
  select sum(e.estimated_usd) + p_parts * v_set.part_price_usd into v_all
    from public.texting_month_estimates(date_trunc('month', v_today)::date) e;

  if v_studio >= v_set.studio_month_alert_usd then v_reached := v_reached || 'studio_month_alert'::text; end if;
  if v_all >= v_set.all_month_alert_usd then v_reached := v_reached || 'all_month_alert'::text; end if;
  if v_day * 100 >= v_set.studio_day_parts * v_set.day_alert_percent then v_reached := v_reached || 'studio_day_alert'::text; end if;
  if v_studio > v_set.studio_month_stop_usd then v_reached := v_reached || 'studio_month_stop'::text; end if;
  if v_all > v_set.all_month_stop_usd then v_reached := v_reached || 'all_month_stop'::text; end if;
  if v_day > v_set.studio_day_parts then v_reached := v_reached || 'studio_day_stop'::text; end if;

  return query select p_studio_id,
    case when 'studio_month_stop' = any (v_reached) then 'studio_month'
         when 'all_month_stop' = any (v_reached) then 'all_month'
         when 'studio_day_stop' = any (v_reached) then 'studio_day'
         else 'open' end,
    v_reached;
end;
$$;
comment on function public.shared_texting_limit_state(uuid, integer) is
  'HON-93 (0663): texting_limit_state for a studio on the shared number: open, studio_month, all_month, studio_day or not_on (the rule does not let it text now), with every limit and alert reached. Writes nothing. service_role only.';

create function public.reserve_shared_texts(p_studio_id uuid, p_parts integer)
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
comment on function public.reserve_shared_texts(uuid, integer) is
  'HON-93 (0663): asks the rule and the limits once more and counts the parts of one text before it is sent from the shared number. service_role only.';

create function public.shared_texting_overview()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select pg_catalog.jsonb_build_object(
    'is_open', w.is_open, 'first_opened_at', w.first_opened_at, 'changed_at', w.changed_at,
    'studios_if_open', public.shared_texting_count_if(true),
    'studios', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'studio_id', j.studio_id, 'state', r.state, 'turned_on_at', g.agreed_at,
               'parts_today', coalesce(d.today, 0), 'parts_month', coalesce(d.month, 0), 'estimated_usd', coalesce(d.month, 0) * l.part_price_usd)
             order by j.studio_id), '[]'::jsonb)
        from public.studio_payment_jurisdictions j
       cross join public.texting_limit_settings l
       cross join lateral public.shared_texting_state(j.studio_id) r
        left join public.studio_shared_texting_agreements g on g.studio_id = j.studio_id
        left join lateral (
          select sum(x.parts) as month, sum(x.parts) filter (where x.day = (now() at time zone 'UTC')::date) as today
            from public.studio_shared_texting_days x
           where x.studio_id = j.studio_id and x.day >= date_trunc('month', now() at time zone 'UTC')::date) d on true
       where j.payment_country = 'CA' and r.by_itself),
    'failed_this_month', (
      select coalesce(pg_catalog.jsonb_object_agg(f.studio_id, f.failed), '{}'::jsonb) from (
        select m.studio_id, count(*) as failed from public.sms_outbound_messages m
         where m.created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC' and m.status in ('refused', 'undelivered', 'failed')
         group by m.studio_id) f))
    from public.shared_texting_switch w;
$$;
comment on function public.shared_texting_overview() is
  'HON-93 (0663): the switch, how many studios start or stop with it, the state and use of each studio the rule may let text, and each studio''s texts that failed this month. For Hone''s admin pages. service_role only.';

do $$
declare
  v_fn   record;
  v_role text;
begin
  for v_fn in select * from (values
    ('public.studio_has_running_plan(uuid)', false),
    ('public.shared_texting_state_if(uuid, boolean)', false),
    ('public.shared_texting_count_if(boolean)', false),
    ('public.start_texts_of_new_canadian_studio()', false),
    ('public.texting_month_estimates(date)', false),
    ('public.texting_cost_overview(date)', true),
    ('public.shared_texting_state(uuid)', true),
    ('public.turn_on_shared_texting(uuid, uuid, text, text)', true),
    ('public.set_shared_texting_open(boolean, integer, text)', true),
    ('public.shared_texting_limit_state(uuid, integer)', true),
    ('public.reserve_shared_texts(uuid, integer)', true),
    ('public.shared_texting_overview()', true)
  ) f(signature, for_service) loop
    execute format('revoke execute on function %s from public, anon, authenticated, service_role', v_fn.signature);
    if v_fn.for_service then
      execute format('grant execute on function %s to service_role', v_fn.signature);
    end if;
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(v_role, v_fn.signature, 'execute') is distinct from (v_role = 'service_role' and v_fn.for_service) then
        raise exception '0663 self-check: % has the wrong right to run %', v_role, v_fn.signature using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(v_role, 'public.shared_texting_switch', 'select, insert, update, delete, truncate')
       or has_table_privilege(v_role, 'public.studio_shared_texting_agreements', 'select, insert, update, delete, truncate')
       or has_table_privilege(v_role, 'public.studio_shared_texting_days', 'select, insert, update, delete, truncate') then
      raise exception '0663 self-check: % holds a privilege on a shared texting table', v_role using errcode = 'check_violation';
    end if;
  end loop;
  if (select w.is_open or w.first_opened_at is not null from public.shared_texting_switch w) then
    raise exception '0663 self-check: the shared number starts closed' using errcode = 'check_violation';
  end if;
end;
$$;

commit;