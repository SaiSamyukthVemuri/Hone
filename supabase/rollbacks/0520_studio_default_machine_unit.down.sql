-- Removes the unit default. Units, the 0435 model default and practitioner defaults are untouched.
begin;
set local lock_timeout = '5s';

drop function if exists public.get_studio_default_machine();
drop function if exists public.clear_studio_default_machine(uuid);
drop function if exists public.set_studio_default_machine(uuid, uuid);
drop trigger if exists studio_machines_clear_default_on_retire on public.studio_machines;
drop function if exists public.studio_machines_clear_default_on_retire();
drop table if exists public.studio_default_machine;
alter table public.studio_machines drop constraint if exists studio_machines_studio_id_uniq;

commit;
