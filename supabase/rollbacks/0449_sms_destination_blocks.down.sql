-- DOWN for 0449 SMS destination blocks. The app reads a missing command as "not blocked", so after this a destination
-- that Twilio reported as 30034 is texted again. Drops the retention triggers, the commands, then both tables.
begin;
set local lock_timeout = '5s';

-- Recorded blocks are DROPPED with their table and re-applying 0449 does not bring them back. So this refuses (55000) while any
-- block exists, and reports the count per studio. Export those counts, then set hone.confirm_0449_block_count to the total for
-- this session and run again. A block is recorded again the next time Twilio reports 30034 for that destination.
do $down$
declare
  v_total bigint;
  v_counts text;
begin
  if pg_catalog.to_regclass('public.sms_destination_blocks') is null then
    return;
  end if;
  lock table public.sms_destination_blocks in access exclusive mode;
  select coalesce(sum(c.n), 0), pg_catalog.string_agg(c.studio_id::text || '=' || c.n::text, ', ' order by c.studio_id)
    into v_total, v_counts
    from (select b.studio_id, count(*) as n from public.sms_destination_blocks b group by b.studio_id) c;
  if v_total = 0 then
    return;
  end if;
  raise notice '0449 down: % recorded 30034 blocks by studio: %', v_total, v_counts;
  if pg_catalog.current_setting('hone.confirm_0449_block_count', true) is distinct from v_total::text then
    raise exception using
      errcode = '55000',
      message = '0449 down refused: recorded 30034 blocks exist and would be dropped',
      detail = 'blocks by studio: ' || v_counts,
      hint = 'Export these counts, then set hone.confirm_0449_block_count = ''' || v_total || ''' for this session and run again.';
  end if;
end
$down$;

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
