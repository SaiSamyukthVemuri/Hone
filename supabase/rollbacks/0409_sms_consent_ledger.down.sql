-- 0409 DOWN: drop the consent ledger, its writer and the purpose type. Run 0410's down file FIRST (its reader reads this table), and roll
-- the APPLICATION back before either. clients.sms_consent_* were never changed by 0409 and stay as they are.
-- IDEMPOTENT.
begin;
set local lock_timeout = '5s';

do $$
begin
  if pg_catalog.to_regclass('public.sms_consent_events') is not null then
    lock table public.sms_consent_events in access exclusive mode;
    if exists (select 1 from public.sms_consent_events) then
      raise exception '0409 down: preserve existing consent evidence' using errcode = 'check_violation';
    end if;
  end if;
  if pg_catalog.to_regtype('public.sms_consent_purpose') is not null then
    drop function if exists public.sms_client_consent_version(uuid, text, public.sms_consent_purpose, uuid, uuid);
    drop function if exists public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text);
  end if;
end $$;
drop trigger if exists sms_end_client_consent on public.clients;
drop function if exists public.sms_end_client_consent();
drop table if exists public.sms_client_consent_bindings;
drop table if exists public.sms_consent_events;
drop function if exists public.sms_bind_current_consent();
drop function if exists public.sms_consent_events_guard();
drop type if exists public.sms_consent_purpose;

commit;
