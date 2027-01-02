-- Roll back the app first. Leave the additive column in place once staff data exists.
begin;
set local lock_timeout = '5s';
lock table public.services in access exclusive mode;
do $retention$
begin
  if exists (select 1 from public.services where staff_booking is not null) then
    raise exception 'Retain 0728. Staff-only service records exist.' using errcode = '23514';
  end if;
end;
$retention$;

do $migration$
declare
  edit record;
  definition text;
begin
  for edit in select * from (values
    ('public.create_appointment_core(text,uuid,uuid,uuid,uuid,uuid,timestamptz,text,text,integer,boolean)',
      $a$and (sv.active or sv.staff_booking = 'enabled')$a$,
      $a$and sv.active = true$a$),
    ('public.receptionist_booking_options(uuid)',
      $a$and (sv.active or sv.staff_booking = 'enabled')$a$,
      $a$and sv.active = true$a$),
    ('public.receptionist_find_openings(uuid,uuid,uuid,date,date,timestamptz)',
      $a$and (sv.active or sv.staff_booking = 'enabled')$a$,
      $a$and sv.active$a$),
    ('public.receptionist_find_openings_v2(uuid,uuid,uuid[],date,date,time,time)',
      $a$and (sv.active or sv.staff_booking = 'enabled')$a$,
      $a$and sv.active$a$),
    ('public.write_owner_tax_collection(uuid,integer,boolean,boolean)',
      $a$and (s.active or s.staff_booking = 'enabled')$a$,
      $a$and s.active$a$),
    ('public.confirm_studio_tax_collection(uuid,integer,text,boolean)',
      $a$and (s.active or s.staff_booking = 'enabled')$a$,
      $a$and s.active$a$)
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

drop trigger services_booking_scope on public.services;
drop function public.guard_service_booking_scope();
alter table public.services drop column staff_booking;

commit;
