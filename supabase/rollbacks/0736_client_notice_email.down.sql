-- Remove application writers first. Do not lose a delivery key or verified contact binding on rollback.
begin;
set local lock_timeout = '5s';
lock table public.email_outbound_messages, public.client_portal_magic_links in access exclusive mode;
do $$
begin
  if exists (select 1 from public.email_outbound_messages where notice_event_id is not null)
    or exists (select 1 from public.client_portal_magic_links where notice_contact_revision is not null)
  then raise exception '0736 rollback refused: preserve delivery and contact evidence' using errcode='55000'; end if;
end $$;
drop function public.claim_client_notice_email(uuid,text,uuid,uuid,text,timestamptz,text,text,jsonb,text[]) restrict;
drop trigger bind_notice_email_revision on public.client_portal_magic_links;
drop function public.bind_notice_email_revision() restrict;
alter table public.client_portal_magic_links drop column notice_contact_revision;
drop trigger notice_email_identity_guard on public.email_outbound_messages;
drop function public.notice_email_identity_guard() restrict;
alter table public.email_outbound_messages drop constraint notice_email_key_ck,
  drop constraint email_outbound_messages_subject_ck, drop constraint email_outbound_messages_purpose_ck;
alter table public.email_outbound_messages
  drop column notice_event_id, drop column notice_recovery, drop column waitlist_entry_id, drop column waitlist_invitation_id,
  add constraint email_outbound_messages_subject_ck check (appointment_id is not null),
  add constraint email_outbound_messages_purpose_ck check (purpose in (
    'appointment_confirmation','appointment_reminder_24h','appointment_reminder_2h','appointment_cancellation','appointment_postcare'
  ));
commit;
