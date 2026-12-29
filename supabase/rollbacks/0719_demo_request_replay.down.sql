-- Roll back the caller first. Leads and their alert records remain intact.
begin;
set local lock_timeout = '5s';
drop function public.record_platform_demo_request(text,text,text,text,text,text,text,text,uuid);
drop table action_replay_internal.demo_submissions;
commit;
