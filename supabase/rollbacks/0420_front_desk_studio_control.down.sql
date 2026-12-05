-- 0420 DOWN: remove admin_set_studio_front_desk. It writes no row and changes no studio: every listing, seat grant, invitation and receptionist
-- row it made stays as it is, and the audit rows it wrote are kept. The 0362 and 0390 commands it reused are untouched.
-- REFUSES (55000, changing nothing) unless the function 0420 created is present.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.admin_set_studio_front_desk(uuid,boolean,integer,uuid,text)') is null then
    raise exception '0420 down: admin_set_studio_front_desk is not present; refusing' using errcode = '55000';
  end if;
end;
$$;

drop function public.admin_set_studio_front_desk(uuid, boolean, integer, uuid, text);

commit;
