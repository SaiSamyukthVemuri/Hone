-- 0428 DOWN: remove waitlist text re-consent. IDEMPOTENT.
--
-- AFTER THIS ROLLBACK every waitlist text to a number that ever said STOP is suppressed again, as before 0428 (fail closed: those
-- clients get email only). The verified re-consent records are DROPPED with their table: export them first if they are needed as
-- evidence. Nothing in the STOP ledger, the consent ledger or any client or entry row is touched.
begin;
set local lock_timeout = '5s';

drop function if exists public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text);
drop function if exists public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea);
drop function if exists public.waitlist_sms_reconsent_state(uuid, uuid, jsonb, text[], bytea);
drop function if exists public.waitlist_sms_reconsent_entry(uuid, uuid, uuid);
drop function if exists public.waitlist_sms_reconsent_assess(uuid, uuid, jsonb, text[]);

drop table if exists public.waitlist_sms_reconsent_events;
drop table if exists public.waitlist_sms_reconsent_attempts;
drop function if exists public.waitlist_sms_reconsent_guard();

commit;
