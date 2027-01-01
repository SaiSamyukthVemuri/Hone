-- Reverts 0413: drops the studio signup alert record, its trigger and its four commands. Deploy an app without the
-- signup alert (lib/platform-alerts/signup-alert*.ts) with it; the app treats a missing command as "nothing to send".
-- The records of which studios were announced are lost; re-applying 0413 backfills every studio that has an active owner
-- as preexisting, so a revert and re-apply never announces an existing studio again.
begin;
set local lock_timeout = '5s';

drop trigger if exists practitioners_note_studio_owner_activation on public.practitioners;
drop function if exists public.note_studio_owner_activation();
drop function if exists public.claim_owner_signup_alerts(uuid);
drop function if exists public.claim_studio_signup_alert(uuid);
drop function if exists public.claim_due_signup_alerts(integer, uuid[]);
drop function if exists public.record_studio_signup_alert_result(uuid, uuid, text);
drop table if exists public.studio_signup_alerts;

commit;
