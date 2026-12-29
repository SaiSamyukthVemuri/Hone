-- Revert the caller first. Keep all intakes and their delivery records.
begin;
set local lock_timeout = '5s';
drop function public.issue_staff_intake_once(uuid,uuid,uuid,uuid,boolean,text);
drop table action_replay_internal.intake_requests;
commit;
