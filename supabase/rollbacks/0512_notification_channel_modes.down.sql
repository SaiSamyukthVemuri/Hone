-- Reverses 0512. Safe at any time: with the columns gone every studio is back to sending email and
-- text independently, which is the behaviour before 0512. Deploy the application without 0512 first.
begin;
set local lock_timeout = '5s';

alter table public.appointments
  drop column sms_reminder_2h_fallback_due_at,
  drop column sms_reminder_24h_fallback_due_at;

alter table public.studios
  drop constraint studios_reminder_2h_email_fallback_needs_both,
  drop constraint studios_reminder_24h_email_fallback_needs_both,
  drop constraint studios_confirmation_email_fallback_needs_both;

alter table public.studios
  drop column reminder_2h_email_fallback,
  drop column reminder_24h_email_fallback,
  drop column confirmation_email_fallback;

commit;
