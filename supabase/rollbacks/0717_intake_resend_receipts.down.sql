-- Roll back the app first. Dropping receipts removes replay protection for old requests.
begin;
set local lock_timeout = '5s';
drop function public.settle_intake_resend(uuid,uuid,uuid,uuid,uuid,text);
drop function public.reserve_intake_resend(uuid,uuid,uuid,uuid,uuid,timestamptz,text);
drop table action_replay_internal.intake_resends;
commit;
