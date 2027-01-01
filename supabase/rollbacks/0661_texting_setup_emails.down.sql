-- 0661 way back. Take the application that uses it back first. Refused once an email was opened or an owner stopped the reminders:
-- applying the file again would forget both, and an owner could get an email twice.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studio_texting_emails) then
    raise exception '0661 way back: emails about texting were sent or stopped; keep them, or remove them first on purpose' using errcode = 'check_violation';
  end if;
end;
$$;

drop function public.studio_texting_reminders_state(uuid);
drop function public.stop_studio_texting_reminders(uuid);
drop function public.finish_studio_texting_email(uuid, uuid, boolean);
drop function public.claim_studio_texting_email(uuid, text[]);
drop function public.studio_texting_emails_due(uuid, text[]);
drop function public.studio_sms_waiting_sweep_batch(integer);
drop table public.studio_texting_emails;
drop function public.studio_made_after(uuid, text);
drop table public.studios_made_before;

commit;
