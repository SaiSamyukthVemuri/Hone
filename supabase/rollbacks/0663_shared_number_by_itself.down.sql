-- 0663 way back. Take the application that uses it back first: without these functions no Canadian studio texts from the shared number, except the one on the operator's list.
-- Refused once a studio turned its texts on or a text was counted: the agreements are evidence, and the month's limits would begin again at zero.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_shared_texting_agreements) or exists (select 1 from public.studio_shared_texting_days) then
    raise exception '0663 way back: a studio turned its texts on or texts were counted; keep them, or remove them first on purpose' using errcode = 'check_violation';
  end if;
end;
$$;

drop trigger start_texts_of_new_canadian_studio on public.studio_payment_jurisdictions;
drop function public.start_texts_of_new_canadian_studio();
drop function public.shared_texting_overview();
drop function public.reserve_shared_texts(uuid, integer);
drop function public.shared_texting_limit_state(uuid, integer);
drop function public.set_shared_texting_open(boolean, integer, text);
drop function public.shared_texting_count_if(boolean);
drop function public.turn_on_shared_texting(uuid, uuid, text, text);
drop function public.shared_texting_state(uuid);
drop function public.shared_texting_state_if(uuid, boolean);
drop function public.studio_has_running_plan(uuid);

-- 0660's two functions as they were.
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

drop table public.studio_shared_texting_days;
drop table public.studio_shared_texting_agreements;
drop table public.shared_texting_switch;
delete from public.studios_made_before where moment = 'canada_opening';

commit;
