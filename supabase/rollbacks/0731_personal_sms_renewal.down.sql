-- 0731: withdraw the application first. Losing even a contact revision could revive an old email link.
-- The derived STOP revision reads the existing 0410 ledger. Never roll back its history, holds or stamps here.
-- In practice this REFUSES soon after the apply: the first ordinary edit of a phone, email, archive or STOP on a client who once agreed to
-- texts writes a revision row, without anybody using renewal. When the client trigger itself does harm, use
-- scripts/ops/sms-renewal-trigger-remove.sql instead: it needs no rollback.
begin;
set local lock_timeout = '5s';

lock table public.sms_consent_events, public.sms_renewal_revisions in access exclusive mode nowait;
do $$
begin
  if exists (select 1 from public.sms_renewal_revisions)
     or exists (select 1 from public.sms_consent_events where source = 'client_portal') then
    raise exception '0731 rollback refused: preserve renewal evidence and invalidated requests' using errcode = '55000';
  end if;
end;
$$;

drop function public.owner_sms_renewals(uuid, uuid, integer);
drop function public.renew_appointment_sms_consent(uuid, uuid, text, text, jsonb, text[], uuid, text, text, text, uuid);
drop function public.sms_renewal_context(uuid, uuid, text, text, jsonb, text[]);
drop function public.sms_renewal_agreement(uuid, uuid, text);
drop trigger if exists invalidate_sms_renewal_on_contact_change on public.clients;
drop function public.invalidate_sms_renewal_on_contact_change();
drop function public.rotate_sms_renewal_revision(uuid);
drop table public.sms_renewal_revisions;
alter table public.sms_consent_events drop constraint sms_consent_events_source_check;
alter table public.sms_consent_events add constraint sms_consent_events_source_check
  check (source in ('public_booking', 'legacy_client_row', 'practitioner_requested'));

commit;
