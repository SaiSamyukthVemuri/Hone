-- 0728. Staff-only services stay outside every generation of the public catalogue.
-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

alter table public.services add column if not exists staff_booking text;
alter table public.services drop constraint if exists services_staff_booking_check;
alter table public.services add constraint services_staff_booking_check
  check (staff_booking is null or (active is false and staff_booking in ('enabled', 'archived')));

comment on column public.services.staff_booking is
  'NULL keeps legacy public/hidden behaviour. Staff-only services stay inactive for all public reads, including older app versions.';

create or replace function public.guard_service_booking_scope() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $guard$
begin
  if (new.staff_booking is null) <> (old.staff_booking is null) then
    raise exception 'Service booking scope is fixed at creation.' using errcode = '23514';
  end if;
  return new;
end;
$guard$;
revoke all on function public.guard_service_booking_scope() from public, anon, authenticated, service_role;
drop trigger if exists services_booking_scope on public.services;
create trigger services_booking_scope before update of staff_booking on public.services
  for each row execute function public.guard_service_booking_scope();

-- Preserve the current actor checks, locks, grants and price rules. Only staff choices
-- expand. Public commands continue to require an active service.
do $migration$
declare
  edit record;
  definition text;
begin
  for edit in select * from (values
    ('public.create_appointment_core(text,uuid,uuid,uuid,uuid,uuid,timestamptz,text,text,integer,boolean)',
      $a$and sv.active = true$a$,
      $a$and (sv.active or sv.staff_booking = 'enabled')$a$),
    ('public.receptionist_booking_options(uuid)',
      $a$and sv.active = true$a$,
      $a$and (sv.active or sv.staff_booking = 'enabled')$a$),
    ('public.receptionist_find_openings(uuid,uuid,uuid,date,date,timestamptz)',
      $a$and sv.active$a$,
      $a$and (sv.active or sv.staff_booking = 'enabled')$a$),
    ('public.receptionist_find_openings_v2(uuid,uuid,uuid[],date,date,time,time)',
      $a$and sv.active$a$,
      $a$and (sv.active or sv.staff_booking = 'enabled')$a$),
    ('public.write_owner_tax_collection(uuid,integer,boolean,boolean)',
      $a$and s.active$a$,
      $a$and (s.active or s.staff_booking = 'enabled')$a$),
    ('public.confirm_studio_tax_collection(uuid,integer,text,boolean)',
      $a$and s.active$a$,
      $a$and (s.active or s.staff_booking = 'enabled')$a$)
  ) as changes(signature, original, replacement) loop
    select pg_catalog.pg_get_functiondef(p.oid) into definition from pg_catalog.pg_proc p
      where p.oid = pg_catalog.to_regprocedure(edit.signature) and p.prosecdef;
    if definition is not null and strpos(definition, edit.replacement) > 0 then continue; end if;
    if definition is null or length(definition) - length(replace(definition, edit.original, '')) <> length(edit.original) then
      raise exception '0728: unexpected definition of %', edit.signature using errcode = '23514';
    end if;
    execute replace(definition, edit.original, edit.replacement);
  end loop;
end;
$migration$;

commit;
