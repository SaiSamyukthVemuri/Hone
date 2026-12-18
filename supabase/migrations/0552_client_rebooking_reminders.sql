-- ORDER: apply this BEFORE the application change ships
-- ===========================================================================
-- 0552 — CLIENT REBOOKING REMINDERS (HON-223)
-- ===========================================================================
--
-- One email to a client who has not booked again within the studio's chosen
-- number of weeks after a completed visit. A NEW CLIENT-FACING SEND, built
-- switched OFF for every studio: turning it on is an operator act.
--
--   1. public.studios
--        send_rebooking_reminders  boolean, default false. Operator-only: a
--                                  guard trigger refuses any change by anon or
--                                  authenticated (owners included), the 0136
--                                  capacity-flag pattern.
--        rebooking_reminder_weeks  smallint 2..52, default 8.
--
--   2. public.clients.optional_email_opted_out_at
--        The client's opt-out of optional (non-appointment) email, stamped by
--        the unsubscribe link in the reminder through
--        record_client_optional_email_opt_out. Appointment confirmations and
--        reminders do not read it. Terminal: a guard trigger refuses any change
--        once it is set, for every role (the 0211 SMS-STOP rule).
--
--   3. public.appointments.rebooking_reminder_{send_attempts,claimed_at,sent_at}
--        "Once per gap" is keyed on the client's last completed visit: the
--        claim columns live on THAT appointment. A later visit opens a new gap
--        with its own columns. A guard trigger refuses any change to them by
--        anon or authenticated, so a reminded gap cannot be reopened.
--
--   4. claim_email_send / record_email_result gain a 'rebooking_reminder'
--      branch. The five existing branches are reproduced verbatim from 0098.
--      The new claim re-checks eligibility inside the same UPDATE, so a client
--      who booked, opted out or was archived after the candidate list was read
--      is not claimed, and two concurrent runs cannot both win.
--
--   5. rebooking_reminder_is_due(appointment, now): the ONE eligibility
--      predicate, used by the claim and by list_due_rebooking_reminders.
--
-- ELIGIBILITY (all must hold):
--   * the studio has send_rebooking_reminders on;
--   * the appointment is completed, and the client has no confirmed or
--     completed appointment starting after it (the owner worklist's active
--     statuses, lib/dashboard/owner-capacity-model.ts), so a future booking or
--     a later visit both end the gap;
--   * the client is not archived, has not opted out of optional email, and has
--     an email address;
--   * in the STUDIO's timezone, today is at least `weeks * 7` days after the
--     visit date, and at most 30 days after that due date. The upper bound keeps
--     a first enable from emailing every client who lapsed years ago.
--
-- WHAT THIS IS NOT. Nothing is sent by this migration and no studio is enabled.
-- No row is written. No browser role gains a grant: every new function is
-- service_role only, and the predicate is not callable by any API role.
-- ===========================================================================

begin;

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Studio setting (off by default; operator-only switch)
-- ---------------------------------------------------------------------------

alter table public.studios
  add column if not exists send_rebooking_reminders boolean not null default false;
alter table public.studios
  add column if not exists rebooking_reminder_weeks smallint not null default 8;
alter table public.studios
  add constraint studios_rebooking_reminder_weeks_ck
    check (rebooking_reminder_weeks between 2 and 52);

create or replace function public.guard_rebooking_reminder_activation()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if current_user in ('anon', 'authenticated')
     and (tg_op = 'INSERT' and new.send_rebooking_reminders
          or tg_op = 'UPDATE'
             and new.send_rebooking_reminders is distinct from old.send_rebooking_reminders) then
    raise exception
      'rebooking reminders are operator-controlled; role % may not change them',
      current_user
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_rebooking_reminder_activation() from public;
revoke all on function public.guard_rebooking_reminder_activation() from anon;
revoke all on function public.guard_rebooking_reminder_activation() from authenticated;
revoke all on function public.guard_rebooking_reminder_activation() from service_role;

create trigger studios_guard_rebooking_reminder_trg
  before insert or update of send_rebooking_reminders
  on public.studios
  for each row
  execute function public.guard_rebooking_reminder_activation();

-- ---------------------------------------------------------------------------
-- 2. Client opt-out of optional email
-- ---------------------------------------------------------------------------

alter table public.clients
  add column if not exists optional_email_opted_out_at timestamptz;

comment on column public.clients.optional_email_opted_out_at is
  'HON-223: the client opted out of optional email (rebooking reminders). Appointment email does not read it.';

-- An opt-out is terminal, for every role, as 0211 makes an SMS STOP terminal. A browser session (anon /
-- authenticated, owners included) may record one, stamped on the database clock, but never clear or move it.
create or replace function public.clients_optional_email_opt_out_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
declare
  v_member constant boolean := current_user in ('anon', 'authenticated');
begin
  if tg_op = 'INSERT' then
    if v_member and new.optional_email_opted_out_at is not null then
      new.optional_email_opted_out_at := pg_catalog.now();
    end if;
    return new;
  end if;

  if old.optional_email_opted_out_at is not null
     and new.optional_email_opted_out_at is distinct from old.optional_email_opted_out_at then
    raise exception 'clients: an optional-email opt-out is terminal and its time is immutable'
      using errcode = 'check_violation';
  end if;

  if v_member
     and old.optional_email_opted_out_at is null
     and new.optional_email_opted_out_at is not null then
    new.optional_email_opted_out_at := pg_catalog.now();
  end if;
  return new;
end;
$$;

revoke all on function public.clients_optional_email_opt_out_guard() from public;
revoke all on function public.clients_optional_email_opt_out_guard() from anon;
revoke all on function public.clients_optional_email_opt_out_guard() from authenticated;
revoke all on function public.clients_optional_email_opt_out_guard() from service_role;

create trigger clients_optional_email_opt_out_guard_trg
  before insert or update of optional_email_opted_out_at
  on public.clients
  for each row
  execute function public.clients_optional_email_opt_out_guard();

create or replace function public.record_client_optional_email_opt_out(
  p_studio_id uuid,
  p_client_id uuid
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_updated integer := 0;
begin
  if p_studio_id is null or p_client_id is null then
    return false;
  end if;
  update public.clients
     set optional_email_opted_out_at = coalesce(optional_email_opted_out_at, pg_catalog.now())
   where id = p_client_id
     and studio_id = p_studio_id;
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

revoke all on function public.record_client_optional_email_opt_out(uuid, uuid) from public;
revoke all on function public.record_client_optional_email_opt_out(uuid, uuid) from anon;
revoke all on function public.record_client_optional_email_opt_out(uuid, uuid) from authenticated;
revoke all on function public.record_client_optional_email_opt_out(uuid, uuid) from service_role;
grant execute on function public.record_client_optional_email_opt_out(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Claim columns on the last completed visit
-- ---------------------------------------------------------------------------

alter table public.appointments
  add column if not exists rebooking_reminder_send_attempts integer not null default 0,
  add column if not exists rebooking_reminder_claimed_at timestamptz,
  add column if not exists rebooking_reminder_sent_at timestamptz;

comment on column public.appointments.rebooking_reminder_claimed_at is
  'HON-223: held by claim_email_send before the provider call; cleared by record_email_result. Stale after 5 minutes.';

-- The claim columns are written only by claim_email_send / record_email_result (SECURITY DEFINER) and the
-- service role. A browser session can never change them, so a gap that was already reminded cannot be reopened.
create or replace function public.appointments_rebooking_reminder_claim_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if current_user in ('anon', 'authenticated')
     and (new.rebooking_reminder_sent_at is distinct from old.rebooking_reminder_sent_at
          or new.rebooking_reminder_send_attempts is distinct from old.rebooking_reminder_send_attempts
          or new.rebooking_reminder_claimed_at is distinct from old.rebooking_reminder_claimed_at) then
    raise exception 'appointments: rebooking reminder delivery state is written only by the claim pair (role %)',
      current_user using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.appointments_rebooking_reminder_claim_guard() from public;
revoke all on function public.appointments_rebooking_reminder_claim_guard() from anon;
revoke all on function public.appointments_rebooking_reminder_claim_guard() from authenticated;
revoke all on function public.appointments_rebooking_reminder_claim_guard() from service_role;

create trigger appointments_rebooking_reminder_claim_guard_trg
  before update of rebooking_reminder_sent_at, rebooking_reminder_send_attempts, rebooking_reminder_claimed_at
  on public.appointments
  for each row
  execute function public.appointments_rebooking_reminder_claim_guard();

-- ---------------------------------------------------------------------------
-- 4. The one eligibility predicate, and the candidate list
-- ---------------------------------------------------------------------------

create or replace function public.rebooking_reminder_is_due(
  p_appointment_id uuid,
  p_now timestamptz
) returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce((
    select true
      from public.appointments a
      join public.studios s on s.id = a.studio_id
      join public.clients c on c.id = a.client_id and c.studio_id = a.studio_id
     where a.id = p_appointment_id
       and a.status = 'completed'
       and s.send_rebooking_reminders
       and c.archived_at is null
       and c.optional_email_opted_out_at is null
       and c.email is not null
       and pg_catalog.strpos(c.email, '@') > 1
       and (a.starts_at at time zone s.timezone)::date
             <= (p_now at time zone s.timezone)::date - (s.rebooking_reminder_weeks * 7)
       and (a.starts_at at time zone s.timezone)::date
             >= (p_now at time zone s.timezone)::date - (s.rebooking_reminder_weeks * 7) - 30
       and not exists (
         select 1
           from public.appointments later
          where later.studio_id = a.studio_id
            and later.client_id = a.client_id
            and later.status in ('confirmed', 'completed')
            and (later.starts_at > a.starts_at
                 or (later.starts_at = a.starts_at and later.id > a.id))
       )
  ), false);
$$;

revoke all on function public.rebooking_reminder_is_due(uuid, timestamptz) from public;
revoke all on function public.rebooking_reminder_is_due(uuid, timestamptz) from anon;
revoke all on function public.rebooking_reminder_is_due(uuid, timestamptz) from authenticated;
revoke all on function public.rebooking_reminder_is_due(uuid, timestamptz) from service_role;
grant execute on function public.rebooking_reminder_is_due(uuid, timestamptz) to service_role;

create or replace function public.list_due_rebooking_reminders(
  p_studio_id uuid,
  p_limit integer
) returns table (appointment_id uuid, client_id uuid)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select a.id, a.client_id
    from public.appointments a
    join public.studios s on s.id = a.studio_id
   where a.studio_id = p_studio_id
     and s.send_rebooking_reminders
     and a.status = 'completed'
     and a.rebooking_reminder_sent_at is null
     and a.rebooking_reminder_send_attempts < 3
     and a.starts_at <= pg_catalog.now() - pg_catalog.make_interval(days => s.rebooking_reminder_weeks * 7 - 2)
     and a.starts_at >= pg_catalog.now() - pg_catalog.make_interval(days => s.rebooking_reminder_weeks * 7 + 32)
     and public.rebooking_reminder_is_due(a.id, pg_catalog.now())
   order by a.starts_at, a.id
   limit greatest(1, least(coalesce(p_limit, 50), 200));
$$;

revoke all on function public.list_due_rebooking_reminders(uuid, integer) from public;
revoke all on function public.list_due_rebooking_reminders(uuid, integer) from anon;
revoke all on function public.list_due_rebooking_reminders(uuid, integer) from authenticated;
revoke all on function public.list_due_rebooking_reminders(uuid, integer) from service_role;
grant execute on function public.list_due_rebooking_reminders(uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 5. claim_email_send / record_email_result: 0098 verbatim + one branch
-- ---------------------------------------------------------------------------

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
  elsif p_email_type = 'rebooking_reminder' then
    update public.appointments
      set rebooking_reminder_send_attempts = rebooking_reminder_send_attempts + 1,
          rebooking_reminder_claimed_at    = v_now
      where id = p_appointment_id
        and rebooking_reminder_sent_at is null
        and rebooking_reminder_send_attempts < 3
        and (rebooking_reminder_claimed_at is null
             or rebooking_reminder_claimed_at < v_stale_cutoff)
        and public.rebooking_reminder_is_due(p_appointment_id, v_now);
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
  elsif p_email_type = 'rebooking_reminder' then
    update public.appointments
      set rebooking_reminder_sent_at    = case when p_success then now() else rebooking_reminder_sent_at end,
          rebooking_reminder_claimed_at = null
      where id = p_appointment_id;
  else
    raise exception 'Unknown email_type: %', p_email_type;
  end if;
end;
$$;

revoke all on function public.claim_email_send(uuid, text) from public;
revoke all on function public.claim_email_send(uuid, text) from anon;
revoke all on function public.claim_email_send(uuid, text) from authenticated;
grant execute on function public.claim_email_send(uuid, text) to service_role;
revoke all on function public.record_email_result(uuid, text, boolean) from public;
revoke all on function public.record_email_result(uuid, text, boolean) from anon;
revoke all on function public.record_email_result(uuid, text, boolean) from authenticated;
grant execute on function public.record_email_result(uuid, text, boolean) to service_role;

commit;
