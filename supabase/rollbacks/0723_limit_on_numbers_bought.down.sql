-- 0723 way back. Take the application that uses it back first: without this function it buys no number. Goes before the way back of 0660.
-- Refused once a purchase was allowed: the limits would begin again at zero.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_number_purchases) then
    raise exception '0723 way back: numbers were bought; keep the record, or remove it first on purpose' using errcode = 'check_violation';
  end if;
end;
$$;

drop function public.allow_studio_number_purchase(uuid, text, integer, boolean);
drop table public.studio_number_purchases;
alter table public.texting_limit_settings
  drop constraint texting_limit_settings_numbers_check,
  drop column numbers_per_day,
  drop column numbers_held;

commit;
