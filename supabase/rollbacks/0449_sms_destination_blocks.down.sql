-- DOWN for 0449 SMS destination blocks. The app reads a missing command as "not blocked", so after this a destination
-- that Twilio reported as 30034 is texted again. Drops the retention triggers, the commands, then both tables.
begin;
set local lock_timeout = '5s';

drop trigger if exists new_client_waitlist_entries_erase_sms_destination on public.new_client_waitlist_entries;
drop trigger if exists clients_erase_sms_destination on public.clients;
drop function if exists public.new_client_waitlist_entries_erase_sms_destination();
drop function if exists public.clients_erase_sms_destination();
drop function if exists public.sms_destination_erase_for_number(uuid, text);
drop function if exists public.sms_destination_blocked(uuid, text, text);
drop function if exists public.record_sms_destination_block(uuid);
drop function if exists public.note_sms_send_destination(uuid, text, text);
drop function if exists public.sms_destination_digest(text);
drop table if exists public.sms_send_destinations;
drop table if exists public.sms_destination_blocks;

commit;
