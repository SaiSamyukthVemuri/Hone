-- Pause reminder delivery and portal writes before rollback. Do not drop
-- real client choices or resume legacy dispatch over existing opt-outs.
begin;
set local lock_timeout = '5s';
lock table public.client_reminder_preferences in access exclusive mode;
do $guard$
begin
  if exists (select 1 from public.client_reminder_preferences) then
    raise exception '0466 rollback refused: preserve reminder preferences and roll forward';
  end if;
end
$guard$;
drop table public.client_reminder_preferences;
commit;
