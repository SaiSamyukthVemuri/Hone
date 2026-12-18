-- 0512: per-notification channel modes. Adds "text, with email if the text can't be sent".
-- ORDER: apply this BEFORE the application change ships
-- Additive. Every new column defaults to false or NULL, so every studio keeps today's behaviour:
-- the existing send_* booleans stay the only truth for each channel, and the mode is derived.
-- A fallback flag is legal only while both of its channels are on.
-- The appointment columns record that a reminder text was refused before handoff, and the start
-- time that refusal was for, so the email pass can send the fallback email after its normal window,
-- until the appointment starts. A stamp counts only while its start matches the appointment's, so a
-- move makes it stale and the new time is tried by text again. The caller passes the start it
-- evaluated, and the command stamps only while the appointment still starts then, so a move between
-- the cron's read and the stamp stamps nothing.
-- They are written only by mark_reminder_email_fallback_due, a service-role command.
begin;
set local lock_timeout = '5s';

alter table public.studios
  add column confirmation_email_fallback boolean not null default false,
  add column reminder_24h_email_fallback boolean not null default false,
  add column reminder_2h_email_fallback boolean not null default false;

alter table public.studios
  add constraint studios_confirmation_email_fallback_needs_both
    check (not confirmation_email_fallback or (send_confirmation_emails and send_confirmation_sms)),
  add constraint studios_reminder_24h_email_fallback_needs_both
    check (not reminder_24h_email_fallback or (send_24h_reminders and send_24h_sms_reminders)),
  add constraint studios_reminder_2h_email_fallback_needs_both
    check (not reminder_2h_email_fallback or (send_2h_reminders and send_2h_sms_reminders));

alter table public.appointments
  add column sms_reminder_24h_fallback_due_at timestamptz,
  add column sms_reminder_24h_fallback_starts_at timestamptz,
  add column sms_reminder_2h_fallback_due_at timestamptz,
  add column sms_reminder_2h_fallback_starts_at timestamptz;

create function public.mark_reminder_email_fallback_due(
  p_appointment_id uuid,
  p_kind           text,
  p_starts_at      timestamptz
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_marked integer;
begin
  if p_appointment_id is null or p_kind is null or p_starts_at is null or p_kind not in ('24h', '2h') then
    return false;
  end if;

  if p_kind = '24h' then
    update public.appointments a
       set sms_reminder_24h_fallback_due_at = now(),
           sms_reminder_24h_fallback_starts_at = p_starts_at
      from public.studios s
     where a.id = p_appointment_id
       and a.starts_at = p_starts_at
       and s.id = a.studio_id
       and s.reminder_24h_email_fallback
       and a.status = 'confirmed'
       and a.sms_reminder_24h_fallback_starts_at is distinct from p_starts_at;
  else
    update public.appointments a
       set sms_reminder_2h_fallback_due_at = now(),
           sms_reminder_2h_fallback_starts_at = p_starts_at
      from public.studios s
     where a.id = p_appointment_id
       and a.starts_at = p_starts_at
       and s.id = a.studio_id
       and s.reminder_2h_email_fallback
       and a.status = 'confirmed'
       and a.sms_reminder_2h_fallback_starts_at is distinct from p_starts_at;
  end if;
  get diagnostics v_marked = row_count;
  return v_marked = 1;
end;
$$;

revoke execute on function public.mark_reminder_email_fallback_due(uuid, text, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.mark_reminder_email_fallback_due(uuid, text, timestamptz) to service_role;

commit;
