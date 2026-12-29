-- Roll the admin console back first. Keep accepted alerts terminal and their
-- operator evidence in admin_action_events, never requeue them on rollback.
begin;
set local lock_timeout = '5s';

drop function public.review_platform_lead_alert(uuid, integer, text, uuid);
alter table public.platform_lead_alerts
  drop constraint platform_lead_alerts_operator_receipt_ck,
  drop column operator_received_at;
commit;
