-- 0476 DOWN: remove the texts agreement sender read. IDEMPOTENT.
--
-- AFTER THIS ROLLBACK the application reads the missing function as "no agreement number" (0428's behaviour): a texts agreement then
-- no longer limits waitlist texts to the number it named. Nothing is written by 0476, so nothing is lost. 0428's tables and functions,
-- the STOP ledger and the consent ledger are not touched.
begin;
set local lock_timeout = '5s';

drop function if exists public.waitlist_sms_texts_agreement_sender(uuid, uuid);

commit;
