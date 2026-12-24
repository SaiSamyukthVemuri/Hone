-- Separate recovery authorization required. Preserve explicit preferences and existing holds.
begin;
set local lock_timeout = '5s';
alter table public.studios alter column booking_steps_v6_enabled set default false;
commit;
