-- Rollback of 0452 (HON-223 rebooking reminders). Restores the 0098 bodies of claim_email_send and
-- record_email_result, then drops the predicate, the candidate list, the opt-out command, the guard trigger and the
-- columns 0452 added.
--
-- DATA LOSS: dropping clients.optional_email_opted_out_at erases every client's recorded opt-out of optional email,
-- and dropping the appointment claim columns erases which gaps were already reminded. Re-applying 0452 afterwards
-- could email those clients again. Refuses while any studio has the reminders switched on: the operator switches
-- them off first.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studios where send_rebooking_reminders) then
    raise exception '0452 rollback: a studio has rebooking reminders on; switch them off first'
      using errcode = '55000';
  end if;
end;
$$;

create or replace function public.claim_email_send(
  p_appointment_id uuid,
  p_email_type text
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_stale_cutoff timestamptz := v_now - interval '5 minutes';
  v_updated integer := 0;
begin
  if p_email_type = 'confirmation' then
    update public.appointments
      set confirmation_send_attempts = confirmation_send_attempts + 1,
          confirmation_claimed_at    = v_now
      where id = p_appointment_id
        and confirmation_sent_at is null
        and confirmation_send_attempts < 3
        and (confirmation_claimed_at is null
             or confirmation_claimed_at < v_stale_cutoff);
    get diagnostics v_updated = row_count;
  elsif p_email_type = 'reminder_24h' then
    update public.appointments
      set reminder_24h_send_attempts = reminder_24h_send_attempts + 1,
          reminder_24h_claimed_at    = v_now
      where id = p_appointment_id
        and reminder_24h_sent_at is null
        and reminder_24h_send_attempts < 3
        and (reminder_24h_claimed_at is null
             or reminder_24h_claimed_at < v_stale_cutoff);
    get diagnostics v_updated = row_count;
  elsif p_email_type = 'reminder_2h' then
    update public.appointments
      set reminder_2h_send_attempts = reminder_2h_send_attempts + 1,
          reminder_2h_claimed_at    = v_now
      where id = p_appointment_id
        and reminder_2h_sent_at is null
        and reminder_2h_send_attempts < 3
        and (reminder_2h_claimed_at is null
             or reminder_2h_claimed_at < v_stale_cutoff);
    get diagnostics v_updated = row_count;
  elsif p_email_type = 'intake_reminder_7d' then
    update public.appointments
      set intake_reminder_7d_send_attempts = intake_reminder_7d_send_attempts + 1,
          intake_reminder_7d_claimed_at    = v_now
      where id = p_appointment_id
        and intake_reminder_7d_sent_at is null
        and intake_reminder_7d_send_attempts < 3
        and (intake_reminder_7d_claimed_at is null
             or intake_reminder_7d_claimed_at < v_stale_cutoff);
    get diagnostics v_updated = row_count;
  elsif p_email_type = 'intake_reminder_3d' then
    update public.appointments
      set intake_reminder_3d_send_attempts = intake_reminder_3d_send_attempts + 1,
          intake_reminder_3d_claimed_at    = v_now
      where id = p_appointment_id
        and intake_reminder_3d_sent_at is null
        and intake_reminder_3d_send_attempts < 3
        and (intake_reminder_3d_claimed_at is null
             or intake_reminder_3d_claimed_at < v_stale_cutoff);
    get diagnostics v_updated = row_count;
  else
    raise exception 'Unknown email_type: %', p_email_type;
  end if;

  return v_updated = 1;
end;
$$;

create or replace function public.record_email_result(
  p_appointment_id uuid,
  p_email_type text,
  p_success boolean
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_email_type = 'confirmation' then
    update public.appointments
      set confirmation_sent_at    = case when p_success then now() else confirmation_sent_at end,
          confirmation_claimed_at = null
      where id = p_appointment_id;
  elsif p_email_type = 'reminder_24h' then
    update public.appointments
      set reminder_24h_sent_at    = case when p_success then now() else reminder_24h_sent_at end,
          reminder_24h_claimed_at = null
      where id = p_appointment_id;
  elsif p_email_type = 'reminder_2h' then
    update public.appointments
      set reminder_2h_sent_at    = case when p_success then now() else reminder_2h_sent_at end,
          reminder_2h_claimed_at = null
      where id = p_appointment_id;
  elsif p_email_type = 'intake_reminder_7d' then
    update public.appointments
      set intake_reminder_7d_sent_at    = case when p_success then now() else intake_reminder_7d_sent_at end,
          intake_reminder_7d_claimed_at = null
      where id = p_appointment_id;
  elsif p_email_type = 'intake_reminder_3d' then
    update public.appointments
      set intake_reminder_3d_sent_at    = case when p_success then now() else intake_reminder_3d_sent_at end,
          intake_reminder_3d_claimed_at = null
      where id = p_appointment_id;
  else
    raise exception 'Unknown email_type: %', p_email_type;
  end if;
end;
$$;

revoke all on function public.claim_email_send(uuid, text) from public, anon, authenticated;
revoke all on function public.record_email_result(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.claim_email_send(uuid, text) to service_role;
grant execute on function public.record_email_result(uuid, text, boolean) to service_role;

drop function public.list_due_rebooking_reminders(uuid, integer);
drop function public.rebooking_reminder_is_due(uuid, timestamptz);
drop function public.record_client_optional_email_opt_out(uuid, uuid);
drop trigger studios_guard_rebooking_reminder_trg on public.studios;
drop trigger clients_optional_email_opt_out_guard_trg on public.clients;
drop function public.clients_optional_email_opt_out_guard();
drop trigger appointments_rebooking_reminder_claim_guard_trg on public.appointments;
drop function public.appointments_rebooking_reminder_claim_guard();
drop function public.guard_rebooking_reminder_activation();

alter table public.appointments
  drop column rebooking_reminder_send_attempts,
  drop column rebooking_reminder_claimed_at,
  drop column rebooking_reminder_sent_at;
alter table public.clients
  drop column optional_email_opted_out_at;
alter table public.studios
  drop constraint studios_rebooking_reminder_weeks_ck,
  drop column rebooking_reminder_weeks,
  drop column send_rebooking_reminders;

commit;
