-- Rollback of 0745 (HON-302). Drops edit_appointment, studios.appointment_edit_notice_enabled and its guard.
-- Writes no appointment data: every edit already made stays on its appointment, with its 'edited' audit row.
-- What is lost: the studio's choice for the service and duration change notice (it is off unless the owner of Hone turned it on).
-- ORDER: roll back the application first (it calls edit_appointment and reads the column), then apply this file.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.edit_appointment(uuid,uuid,uuid,timestamptz,timestamptz,uuid,uuid,text,timestamptz,uuid,integer,uuid,boolean,text,boolean)') is null then
    raise exception '0745 rollback: 0745 is not applied; refusing' using errcode = '55000';
  end if;
end;
$$;

drop function public.edit_appointment(uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, text, timestamptz, uuid, integer, uuid, boolean, text, boolean);
drop trigger studios_guard_edit_notice_flag_trg on public.studios;
drop function public.guard_appointment_edit_notice_activation();
alter table public.studios drop column appointment_edit_notice_enabled;

commit;
