-- Roll back the application to its four-argument RPC before applying this file.
-- The original 0173 body and service-only grants are unchanged. Preserve notes and audit.

begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.set_appointment_notes(uuid,uuid,uuid,text)'))
     is distinct from '0b339286efcec305ce9fdeac99b42cd1' then
    raise exception 'Unexpected function body for public.set_appointment_notes(uuid,uuid,uuid,text)';
  end if;
  if (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.set_appointment_notes_if_current(uuid,uuid,uuid,text,text)'))
     is distinct from 'd31cd3d1ceed06c1719af086f61ef5a4' then
    raise exception 'Unexpected function body for public.set_appointment_notes_if_current(uuid,uuid,uuid,text,text)';
  end if;
end;
$$;

drop function public.set_appointment_notes_if_current(uuid,uuid,uuid,text,text);

commit;
