-- Withdraw the dispatcher and UI first. Never erase choices, switch decisions or delivery evidence.
begin;
set local lock_timeout = '5s';
lock table public.appointment_change_sms_settings, public.appointment_change_sms_choices,
           public.appointment_change_sms_events, public.sms_outbound_messages in access exclusive mode nowait;
do $$
begin
  if exists (select 1 from public.appointment_change_sms_settings)
     or exists (select 1 from public.appointment_change_sms_choices)
     or exists (select 1 from public.appointment_change_sms_events)
     or exists (select 1 from public.sms_outbound_messages where purpose in ('appointment_cancellation','appointment_reschedule'))
  then raise exception '0734 rollback refused: preserve appointment change SMS decisions and history' using errcode='55000';
  end if;
end $$;

drop function public.finish_appointment_change_sms(uuid,uuid,boolean);
drop function public.authorize_appointment_change_sms(uuid,uuid,text,jsonb,text[],text,text,text);
drop function public.claim_appointment_change_sms(uuid,uuid);
drop function public.appointment_change_sms_target(uuid);
drop function public.appointment_change_sms_window(text,timestamptz);
drop trigger guard_successor_sms_confirmation on public.appointments;
drop function public.guard_successor_sms_confirmation();
drop function public.appointment_change_sms_legacy_confirmation(uuid,uuid);
drop trigger supersede_appointment_change_sms on public.appointments;
drop function public.supersede_appointment_change_sms();
drop trigger enqueue_appointment_change_sms on public.appointment_audit;
drop function public.enqueue_appointment_change_sms();
drop function public.appointment_change_sms_consent(uuid,uuid,uuid,text,text,jsonb,text[],text,text,text,text,text);
drop function public.appointment_change_sms_authority(uuid,uuid,text,jsonb,text[]);
drop function public.owner_appointment_change_sms(uuid,boolean,boolean);
alter table public.sms_outbound_messages drop constraint sms_outbound_messages_purpose_ck;
alter table public.sms_outbound_messages add constraint sms_outbound_messages_purpose_ck check (purpose in (
  'appointment_confirmation','appointment_reminder_24h','appointment_reminder_2h',
  'waitlist_invitation','waitlist_join_acknowledgement'
));
drop table public.appointment_change_sms_events;
drop table public.appointment_change_sms_choices;
drop table public.appointment_change_sms_settings;
drop function public.appointment_change_sms_immutable();
commit;
