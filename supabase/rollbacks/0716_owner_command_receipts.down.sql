-- Roll back the app first. Existing rules, queue claims and calendar hashes
-- stay in place. Dropping receipts removes replay protection for old requests.
begin;
set local lock_timeout = '5s';
drop function public.create_studio_tax_once(uuid,text,integer,date,boolean,uuid);
drop function public.rotate_own_calendar_feed_token_once(uuid,text,uuid);
drop function public.create_recurring_break_rule_once(uuid,text,integer[],time,time,boolean,uuid,date,uuid,uuid);
drop function public.claim_new_client_waitlist_entries_once(uuid,uuid,integer,uuid);
drop function action_replay_internal.reserve(uuid,uuid,text,uuid,jsonb);
drop table action_replay_internal.receipts;
drop schema action_replay_internal;
commit;
