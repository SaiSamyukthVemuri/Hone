-- 0428 DOWN: remove waitlist text re-consent. IDEMPOTENT.
--
-- AFTER THIS ROLLBACK the application's choice read fails, so every waitlist text is skipped (fail closed: email only) until the
-- application is rolled back too. The recorded choices are DROPPED with their table: export them first if they are needed as
-- evidence. Nothing in the STOP ledger, the consent ledger or any client or entry row is touched.
begin;
set local lock_timeout = '5s';

drop function if exists public.waitlist_start_reply_entries(text);
drop function if exists public.record_waitlist_sms_email_only(uuid, uuid, text, jsonb, text[], text, bytea, text, text);
drop function if exists public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text);
drop function if exists public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea);
drop function if exists public.waitlist_sms_reconsent_state(uuid, uuid, bytea);
drop function if exists public.waitlist_sms_reconsent_entry(uuid, uuid, uuid);
drop function if exists public.waitlist_sms_reconsent_assess(uuid, uuid, jsonb, text[]);

drop table if exists public.waitlist_sms_reconsent_events;
drop table if exists public.waitlist_sms_reconsent_attempts;
drop function if exists public.waitlist_sms_reconsent_guard();

commit;
