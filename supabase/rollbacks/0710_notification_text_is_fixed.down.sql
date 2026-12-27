-- Rollback for 0710 (EMERGENCY ONLY): restores the table grants from before 0710. No data changes.
begin;
set local lock_timeout = '5s';

revoke update (read_at) on table public.practitioner_notifications from authenticated;
grant all on table public.practitioner_notifications to anon, authenticated;

commit;
