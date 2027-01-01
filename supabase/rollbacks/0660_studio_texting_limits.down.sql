-- 0660 way back. Take the application that uses it back first: without these functions it sends no text from a studio's own subaccount.
-- Refused once a part was counted or a cost was read: the month's limits would begin again at zero.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_texting_days) or exists (select 1 from public.studio_texting_costs) then
    raise exception '0660 way back: texts were counted or costs were read; keep them, or remove them first on purpose' using errcode = 'check_violation';
  end if;
end;
$$;

drop function public.texting_cost_overview(date);
drop function public.save_studio_texting_costs(text, date, date, numeric, numeric, numeric, numeric);
drop function public.texting_cost_reads_due(integer);
drop function public.reserve_studio_texts(text, integer);
drop function public.texting_limit_state(text, integer);
drop function public.texting_month_estimates(date);
drop table public.studio_texting_costs;
drop table public.studio_texting_days;
drop table public.texting_limit_settings;

commit;
