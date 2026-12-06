-- 0425 DOWN: drop the owner number-setup consent record and its writer, and the short-lived test-number verifications (disposable:
-- an hour of Verify results keyed by number HMAC, no codes), and the studio's confirmed texting name and HELP contact (HELP then answers with Hone
-- support). Roll the APPLICATION back first: with the writer gone, the
-- picker refuses every setup (consent_record_failed), which is the safe direction.
--
-- REFUSES if any consent row exists: those rows are the only evidence that an owner agreed to a number that may now be live. Export them
-- first (a deliberate, recorded step), then delete them by hand with the studio's parent gone, or keep the table. IDEMPOTENT.
begin;
set local lock_timeout = '5s';

do $down$
begin
  if to_regclass('public.studio_sms_sender_owner_consents') is not null
     and exists (select 1 from public.studio_sms_sender_owner_consents) then
    raise exception '0425 down refused: owner consent rows exist; they are evidence for live numbers' using errcode = '55000';
  end if;
end;
$down$;

drop function if exists public.start_studio_sms_test_verification(uuid, uuid, text, text);
drop function if exists public.pending_studio_sms_test_verification(uuid, uuid, uuid, text);
drop function if exists public.approve_studio_sms_test_verification(uuid, uuid, uuid, text);
drop function if exists public.consume_studio_sms_test_verification(uuid, uuid, uuid, text);
drop table if exists public.studio_sms_sender_test_verifications;
drop function if exists public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text);
drop table if exists public.studio_sms_identities;
drop table if exists public.studio_sms_sender_owner_consents;
drop function if exists public.studio_sms_sender_owner_consents_guard();

commit;
