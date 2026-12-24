-- Reverses 0512. Refuses while any studio uses "text, or email if the text can't be sent", because
-- dropping the flag would silently turn that choice into sending both. Switch those studios to another
-- mode first. Deploy the application without 0512 before reversing.
begin;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from public.studios
             where confirmation_email_fallback or reminder_24h_email_fallback or reminder_2h_email_fallback) then
    raise exception 'A studio uses email fallback; switch it to another mode before reversing 0512';
  end if;
end $$;

drop function public.mark_reminder_email_fallback_due(uuid, text, timestamptz);

alter table public.appointments
  drop column sms_reminder_2h_fallback_starts_at,
  drop column sms_reminder_2h_fallback_due_at,
  drop column sms_reminder_24h_fallback_starts_at,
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
