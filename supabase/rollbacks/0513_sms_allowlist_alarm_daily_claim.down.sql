-- Rollback of 0513 (HON-93). Drops the daily claim index; no rows change.
begin;
set local lock_timeout = '5s';
drop index if exists public.ops_alerts_sms_allowlist_alarm_daily_claim;
commit;
