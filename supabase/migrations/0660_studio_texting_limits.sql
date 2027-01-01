-- ORDER: apply this BEFORE the application change ships
-- 0660 HON-93: what each studio's texting costs at Twilio, and the limits that stop it.
--
-- For studios with a subaccount of their own (0650). The account in use before 0650 has no row here and no limit: nothing changes for it.
--
-- LIMITS. One row of settings: a studio's month (alert 25, stop 75 US dollars), all studios together in a month (alert 200, stop 500) and a
-- studio's day (500 message parts, alert at 80 percent). Only an operator changes them, in SQL. Months and days are GMT, as Twilio counts.
--
-- THE ESTIMATE. Twilio's figure for the month up to the last day that was read, plus the parts Hone sent on each later day at an upper price.
-- 0.02 is above the dearest published part (0.0083 and a carrier fee of 0.0087), so the estimate does not run behind for texts Hone sends.
-- Without a reading every day of the month is counted that way. A part is counted before it is sent, so a refused text counts as well.
-- Two texts at the same moment from different studios can pass the limit for all studios by a few parts; one studio's texts wait for each other.
-- Incoming texts are in Twilio's figure only. Answers to STOP, START and HELP are not counted or stopped here.
--
-- A TEXT NOBODY COULD CHECK. While 0650 has a studio's incoming texts marked or being read again, one of them may be a STOP, so nothing is
-- sent for that studio. The mark and the count take the same row, so no server can go on with a key it still holds.
--
-- LOCKS: none on a table that exists, apart from the brief lock a foreign key needs on studio_twilio_accounts.
begin;
set local lock_timeout = '5s';

create table public.texting_limit_settings (
  only_row               boolean primary key default true,
  studio_month_alert_usd numeric(10, 2) not null default 25,
  studio_month_stop_usd  numeric(10, 2) not null default 75,
  all_month_alert_usd    numeric(10, 2) not null default 200,
  all_month_stop_usd     numeric(10, 2) not null default 500,
  studio_day_parts       integer not null default 500,
  day_alert_percent      integer not null default 80,
  part_price_usd         numeric(8, 4) not null default 0.02,
  updated_at             timestamptz not null default now(),
  constraint texting_limit_settings_only_row_check check (only_row),
  constraint texting_limit_settings_studio_month_check check (studio_month_alert_usd > 0 and studio_month_alert_usd < studio_month_stop_usd),
  constraint texting_limit_settings_all_month_check check (all_month_alert_usd > 0 and all_month_alert_usd < all_month_stop_usd),
  constraint texting_limit_settings_all_covers_one_check check (studio_month_stop_usd <= all_month_stop_usd),
  constraint texting_limit_settings_day_check check (studio_day_parts > 0 and day_alert_percent between 1 and 99),
  constraint texting_limit_settings_part_price_check check (part_price_usd >= 0.017)
);
comment on table public.texting_limit_settings is
  'HON-93 (0660): the texting limits for studios with their own Twilio subaccount, one row. Changed by an operator only. The price of a part may not go below the dearest published one.';
insert into public.texting_limit_settings default values;

create table public.studio_texting_days (
  account_sid text not null references public.studio_twilio_accounts(account_sid),
  day         date not null,
  parts       integer not null,
  primary key (account_sid, day),
  constraint studio_texting_days_parts_check check (parts > 0)
);
comment on table public.studio_texting_days is
  'HON-93 (0660): message parts Hone set out to send from a studio''s subaccount on each GMT day. Holds no phone and no text.';
create index studio_texting_days_day_idx on public.studio_texting_days (day);

create table public.studio_texting_costs (
  account_sid      text not null references public.studio_twilio_accounts(account_sid),
  month            date not null,
  through          date not null,
  messages_usd     numeric(12, 5) not null,
  carrier_fees_usd numeric(12, 5) not null,
  numbers_usd      numeric(12, 5) not null,
  total_usd        numeric(12, 5) not null,
  read_at          timestamptz not null default now(),
  primary key (account_sid, month),
  constraint studio_texting_costs_month_check check (month = date_trunc('month', month)::date),
  constraint studio_texting_costs_through_check check (through >= month and through < (month + interval '1 month')::date),
  constraint studio_texting_costs_amounts_check check (least(messages_usd, carrier_fees_usd, numbers_usd, total_usd) >= 0)
);
comment on table public.studio_texting_costs is
  'HON-93 (0660): what Twilio says a studio''s subaccount cost in a GMT month, up to and including the day in through. No row means not read, never zero. total_usd is Twilio''s own total; the three others are its categories and may not add up to it.';

alter table public.texting_limit_settings enable row level security;
alter table public.studio_texting_days enable row level security;
alter table public.studio_texting_costs enable row level security;
revoke all on table public.texting_limit_settings, public.studio_texting_days, public.studio_texting_costs from public, anon, authenticated, service_role;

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
   group by a.account_sid, c.total_usd, c.through, s.part_price_usd;
$$;
comment on function public.texting_month_estimates(date) is
  'HON-93 (0660): each subaccount''s cost in a GMT month, Twilio''s figure plus Hone''s estimate for the days after it. No API role may run it.';

create or replace function public.texting_limit_state(p_account_sid text, p_parts integer default 1)
returns table (studio_id uuid, decision text, reached text[])
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_today   date := (now() at time zone 'UTC')::date;
  v_account public.studio_twilio_accounts%rowtype;
  v_set     public.texting_limit_settings%rowtype;
  v_studio  numeric;
  v_all     numeric;
  v_day     integer;
  v_reached text[] := '{}';
begin
  if p_parts is null or p_parts < 1 then
    raise exception 'texting_limit_state: a text has at least one part' using errcode = 'invalid_parameter_value';
  end if;
  select a.* into v_account from public.studio_twilio_accounts a where a.account_sid = p_account_sid and a.state = 'active';
  if not found then
    return query select null::uuid, 'unknown_account'::text, v_reached;
    return;
  end if;
  -- A client's text to this studio may be a STOP nobody read yet. finish_twilio_inbound_check (0650) ends the wait.
  if v_account.inbound_unchecked_at is not null or v_account.inbound_lease_until is not null then
    return query select v_account.studio_id, 'unchecked_texts'::text, v_reached;
    return;
  end if;
  select s.* into strict v_set from public.texting_limit_settings s;
  select max(e.estimated_usd) filter (where e.account_sid = p_account_sid), sum(e.estimated_usd)
    into v_studio, v_all
    from public.texting_month_estimates(date_trunc('month', v_today)::date) e;
  v_studio := v_studio + p_parts * v_set.part_price_usd;
  v_all := v_all + p_parts * v_set.part_price_usd;
  v_day := p_parts + coalesce((select d.parts from public.studio_texting_days d where d.account_sid = p_account_sid and d.day = v_today), 0);

  if v_studio >= v_set.studio_month_alert_usd then v_reached := v_reached || 'studio_month_alert'::text; end if;
  if v_all >= v_set.all_month_alert_usd then v_reached := v_reached || 'all_month_alert'::text; end if;
  if v_day * 100 >= v_set.studio_day_parts * v_set.day_alert_percent then v_reached := v_reached || 'studio_day_alert'::text; end if;
  if v_studio > v_set.studio_month_stop_usd then v_reached := v_reached || 'studio_month_stop'::text; end if;
  if v_all > v_set.all_month_stop_usd then v_reached := v_reached || 'all_month_stop'::text; end if;
  if v_day > v_set.studio_day_parts then v_reached := v_reached || 'studio_day_stop'::text; end if;

  return query select v_account.studio_id,
    case when 'studio_month_stop' = any (v_reached) then 'studio_month'
         when 'all_month_stop' = any (v_reached) then 'all_month'
         when 'studio_day_stop' = any (v_reached) then 'studio_day'
         else 'open' end,
    v_reached;
end;
$$;
comment on function public.texting_limit_state(text, integer) is
  'HON-93 (0660): may this subaccount send so many more parts now: open, studio_month, all_month, studio_day, unchecked_texts (a client''s text could not be checked yet) or unknown_account, and every limit and alert it has reached. Writes nothing. service_role only.';

create or replace function public.reserve_studio_texts(p_account_sid text, p_parts integer)
returns table (studio_id uuid, decision text, reached text[])
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_state record;
begin
  -- One studio's texts wait for each other here, so its last parts are never given out twice.
  perform 1 from public.studio_twilio_accounts a where a.account_sid = p_account_sid for no key update;
  select s.* into strict v_state from public.texting_limit_state(p_account_sid, p_parts) s;
  if v_state.decision = 'open' then
    insert into public.studio_texting_days as d (account_sid, day, parts)
    values (p_account_sid, (now() at time zone 'UTC')::date, p_parts)
    on conflict (account_sid, day) do update set parts = d.parts + excluded.parts;
  end if;
  return query select v_state.studio_id, v_state.decision, v_state.reached;
end;
$$;
comment on function public.reserve_studio_texts(text, integer) is
  'HON-93 (0660): counts the parts of one text before it is sent, or refuses them at a limit. service_role only.';

create or replace function public.texting_cost_reads_due(p_limit integer default 50)
returns table (account_sid text, month date, through date)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  -- Twilio does not say how late a day's figure can still change, so the last day read is the one before yesterday,
  -- and a month that ended is read again until the seventh.
  with t as (
    select (now() at time zone 'UTC')::date as today
  ), m as (
    select date_trunc('month', today - 2)::date as month, today from t
    union
    select date_trunc('month', today - interval '1 month')::date, today from t where extract(day from today) <= 7
  ), wanted as (
    select m.month, least((m.month + interval '1 month')::date - 1, m.today - 2) as through, m.today from m
  )
  select a.account_sid, w.month, w.through
    from public.studio_twilio_accounts a
   cross join wanted w
    left join public.studio_texting_costs c on c.account_sid = a.account_sid and c.month = w.month
   where a.account_sid is not null
     and (a.state <> 'closed' or a.updated_at > now() - interval '40 days')
     and (a.created_at at time zone 'UTC')::date <= w.through
     and (c.read_at is null or (c.read_at at time zone 'UTC')::date < w.today)
   order by c.read_at nulls first, a.account_sid, w.month
   limit greatest(1, least(coalesce(p_limit, 50), 200));
$$;
comment on function public.texting_cost_reads_due(integer) is
  'HON-93 (0660): which subaccounts and months still need today''s reading of their cost, the longest unread first. service_role only.';

create or replace function public.save_studio_texting_costs(
  p_account_sid text, p_month date, p_through date, p_messages_usd numeric, p_carrier_fees_usd numeric, p_numbers_usd numeric, p_total_usd numeric)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_through >= (now() at time zone 'UTC')::date then
    raise exception 'save_studio_texting_costs: only a day that has ended can be read' using errcode = 'invalid_parameter_value';
  end if;
  insert into public.studio_texting_costs as c (account_sid, month, through, messages_usd, carrier_fees_usd, numbers_usd, total_usd)
  values (p_account_sid, p_month, p_through, p_messages_usd, p_carrier_fees_usd, p_numbers_usd, p_total_usd)
  on conflict (account_sid, month) do update
     set through = excluded.through, messages_usd = excluded.messages_usd, carrier_fees_usd = excluded.carrier_fees_usd,
         numbers_usd = excluded.numbers_usd, total_usd = excluded.total_usd, read_at = now()
   where c.through <= excluded.through;
  return found;
end;
$$;
comment on function public.save_studio_texting_costs(text, date, date, numeric, numeric, numeric, numeric) is
  'HON-93 (0660): stores Twilio''s figures for a subaccount''s month; false when a later day was already stored. service_role only.';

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
         e.estimated_usd, sum(e.estimated_usd) over (),
         s.studio_month_alert_usd, s.studio_month_stop_usd, s.all_month_alert_usd, s.all_month_stop_usd, s.studio_day_parts, s.day_alert_percent
    from m
   cross join public.texting_limit_settings s
   cross join lateral public.texting_month_estimates(m.month) e
    join public.studio_twilio_accounts a on a.account_sid = e.account_sid
    left join public.studio_texting_costs c on c.account_sid = a.account_sid and c.month = m.month
   order by e.estimated_usd desc, a.reference;
$$;
comment on function public.texting_cost_overview(date) is
  'HON-93 (0660): texting cost and limits of every studio with its own subaccount, for Hone''s admin pages. Null amounts mean not read yet. reference is the account''s name at Twilio. service_role only.';

revoke execute on function public.texting_month_estimates(date) from public, anon, authenticated, service_role;
revoke execute on function public.texting_limit_state(text, integer) from public, anon, authenticated, service_role;
revoke execute on function public.reserve_studio_texts(text, integer) from public, anon, authenticated, service_role;
revoke execute on function public.texting_cost_reads_due(integer) from public, anon, authenticated, service_role;
revoke execute on function public.save_studio_texting_costs(text, date, date, numeric, numeric, numeric, numeric) from public, anon, authenticated, service_role;
revoke execute on function public.texting_cost_overview(date) from public, anon, authenticated, service_role;
grant execute on function public.texting_limit_state(text, integer) to service_role;
grant execute on function public.reserve_studio_texts(text, integer) to service_role;
grant execute on function public.texting_cost_reads_due(integer) to service_role;
grant execute on function public.save_studio_texting_costs(text, date, date, numeric, numeric, numeric, numeric) to service_role;
grant execute on function public.texting_cost_overview(date) to service_role;

do $$
declare
  v_fn   record;
  v_role text;
begin
  for v_fn in select * from (values
    ('public.texting_month_estimates(date)', false),
    ('public.texting_limit_state(text, integer)', true),
    ('public.reserve_studio_texts(text, integer)', true),
    ('public.texting_cost_reads_due(integer)', true),
    ('public.save_studio_texting_costs(text, date, date, numeric, numeric, numeric, numeric)', true),
    ('public.texting_cost_overview(date)', true)
  ) f(signature, for_service) loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(v_role, v_fn.signature, 'execute') is distinct from (v_role = 'service_role' and v_fn.for_service) then
        raise exception '0660 self-check: % has the wrong right to run %', v_role, v_fn.signature using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(v_role, 'public.texting_limit_settings', 'select, insert, update, delete, truncate')
       or has_table_privilege(v_role, 'public.studio_texting_days', 'select, insert, update, delete, truncate')
       or has_table_privilege(v_role, 'public.studio_texting_costs', 'select, insert, update, delete, truncate') then
      raise exception '0660 self-check: % holds a privilege on a texting cost table', v_role using errcode = 'check_violation';
    end if;
  end loop;
  if (select (studio_month_alert_usd, studio_month_stop_usd, all_month_alert_usd, all_month_stop_usd, studio_day_parts, day_alert_percent)
        from public.texting_limit_settings) is distinct from (25::numeric, 75::numeric, 200::numeric, 500::numeric, 500, 80) then
    raise exception '0660 self-check: the limits are not the approved ones' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
