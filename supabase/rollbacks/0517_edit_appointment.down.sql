-- Rollback of 0517 (HON-302). Drops edit_appointment and studios.appointment_edit_notice_enabled.
-- Writes no appointment data: every edit already made stays on its appointment, with its 'edited' audit row.
-- What is lost: the studio's choice for the service and duration change notice (it is off unless the owner of Hone turned it on).
-- ORDER: roll back the application first (it calls edit_appointment and reads the column), then apply this file.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.edit_appointment(uuid,uuid,uuid,timestamptz,timestamptz,uuid,uuid,text,timestamptz,uuid,integer,uuid,boolean,text,boolean)') is null then
    raise exception '0517 rollback: 0517 is not applied; refusing' using errcode = '55000';
  end if;
end;
$$;

drop function public.edit_appointment(uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, text, timestamptz, uuid, integer, uuid, boolean, text, boolean);
alter table public.studios drop column appointment_edit_notice_enabled;

commit;
