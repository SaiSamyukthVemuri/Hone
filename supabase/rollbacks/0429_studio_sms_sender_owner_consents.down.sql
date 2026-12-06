-- 0429 DOWN: drop the owner number-setup consent record and its writer, and the short-lived test-number verifications (disposable:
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
    raise exception '0429 down refused: owner consent rows exist; they are evidence for live numbers' using errcode = '55000';
  end if;
end;
$down$;

-- Restore 0426's HELP lookup body (display name and contact null) BEFORE the identities table it reads is dropped.
create or replace function public.sms_help_studio_for_number(
  p_phone_number text
)
returns table (studio_name text, display_name text, help_contact text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select st.name as studio_name,
         null::text as display_name,
         null::text as help_contact
    from public.studios st
   where st.id = (
           select (pg_catalog.array_agg(s.studio_id))[1]
             from public.studio_sms_senders s
            where s.phone_number = p_phone_number
              and s.status = 'active'
           having pg_catalog.count(*) = 1
         );
$$;

comment on function public.sms_help_studio_for_number(text) is
  'HON-93 (Privacy addenda C.5, D). What a HELP reply to this +E.164 number may say: the studio name, display name and owner-confirmed texting contact (the last two null until #2012). A row only when exactly one ACTIVE sender holds the number; not affected by a studio SMS pause. No id, no client data. service_role only.';

-- Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE to anon, authenticated AND service_role at function-create time; every one is revoked
-- by name first, then service_role alone is granted.
revoke execute on function public.sms_help_studio_for_number(text) from public;
revoke execute on function public.sms_help_studio_for_number(text) from anon;
revoke execute on function public.sms_help_studio_for_number(text) from authenticated;
revoke execute on function public.sms_help_studio_for_number(text) from service_role;
grant execute on function public.sms_help_studio_for_number(text) to service_role;

drop function if exists public.studio_sms_campaign_sweep_batch(integer);
drop table if exists public.studio_sms_campaign_sweep_attempts;
drop function if exists public.start_studio_sms_test_verification(uuid, uuid, text, text);
drop function if exists public.pending_studio_sms_test_verification(uuid, uuid, uuid, text);
drop function if exists public.approve_studio_sms_test_verification(uuid, uuid, uuid, text);
drop function if exists public.consume_studio_sms_test_verification(uuid, uuid, uuid, text);
drop function if exists public.purge_expired_studio_sms_test_verifications();
drop table if exists public.studio_sms_sender_test_verifications;
drop function if exists public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text);
drop table if exists public.studio_sms_identities;
drop table if exists public.studio_sms_sender_owner_consents;
drop function if exists public.studio_sms_sender_owner_consents_guard();

commit;
