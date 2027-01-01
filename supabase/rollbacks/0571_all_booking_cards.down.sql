begin;
set local lock_timeout = '5s';
lock table public.studios in access exclusive mode;
do $$
begin
  if exists (select from pg_catalog.pg_trigger where tgrelid='public.studios'::regclass
             and tgname='studios_booking_card_scope')
     or exists (select from public.studios where booking_all_card_mode is not null) then
    raise exception '0571 rollback refused while any studio requires all booking cards';
  end if;
end
$$;
drop trigger appointments_require_new_booking_card on public.appointments;
drop function public.require_new_booking_card();
drop function public.issue_desk_card_proof(uuid,uuid,uuid,uuid,text,text,text,boolean,uuid,uuid,timestamptz,timestamptz);
drop table booking_card_internal.desk_proofs;
drop schema booking_card_internal;
drop function public.all_booking_card_ready(uuid,uuid);
drop function public.booking_card_recheck_studio();
drop function public.booking_card_enforce_scope();
drop function public.booking_card_eligible(public.studios,text);
alter table public.studios drop column booking_all_card_mode;
commit;
