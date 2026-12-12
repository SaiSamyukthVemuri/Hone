-- 0409 DOWN: drop the consent ledger, its writer and the purpose type. Run 0410's down file FIRST (its reader reads this table), and roll
-- the APPLICATION back before either. clients.sms_consent_* were never changed by 0409 and stay as they are.
-- IDEMPOTENT.
begin;
set local lock_timeout = '5s';

drop function if exists public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text);
drop table if exists public.sms_consent_events;
drop function if exists public.sms_consent_events_guard();
drop type if exists public.sms_consent_purpose;

commit;
