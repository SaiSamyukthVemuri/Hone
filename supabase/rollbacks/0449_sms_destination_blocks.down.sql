-- DOWN for 0449 SMS destination blocks. The app reads a missing command as "not blocked", so after this a destination
-- that Twilio reported as 30034 is texted again. Drops the three commands, then the table.
begin;
set local lock_timeout = '5s';

drop function if exists public.sms_destination_blocked(uuid, text, text);
drop function if exists public.record_sms_destination_block(uuid, text);
drop function if exists public.sms_destination_digest(text);
drop table if exists public.sms_destination_blocks;

commit;
