-- 0554 (HON-83): reversible studio suspension.
-- ORDER: apply this BEFORE the application change ships
--
-- A platform admin can suspend a studio and restore it. Suspension REFUSES at read and write
-- time; it deletes nothing, deactivates nothing, revokes no session and rewrites no expiry.
-- Restore clears one column and every surface comes back with the same data.
--
-- WHAT THIS FILE ADDS
--   * studios.suspended_at: null = active, a timestamp = suspended since then.
--   * studio_lifecycle_events: append-only who / when / why record of every suspend and restore,
--     with a unique request id so a retried click replays the first answer. No FK to studios, the
--     same audit posture as admin_action_events (0113): the record must outlive a later permanent
--     deletion of the studio.
--   * set_studio_suspension: the ONLY writer of both (service_role; the admin action calls it
--     after its isAdmin check). studios_suspension_guard refuses any other write of the column.
--   * my_suspended_studios: the signed-in user's own suspended studios, so /no-access and the
--     desk can say why instead of showing the invite-only copy.
--
-- WHERE IT IS ENFORCED IN THE DATABASE
--   * is_studio_member / is_studio_owner: every staff RLS policy (and the select policy on
--     practitioners and studios themselves) refuses a suspended studio. A user who is staff in
--     two studios keeps the other one.
--   * session_actor_practitioner, own_practitioner_in_studio, receptionist_actor_id: the central
--     actor resolvers used by the definer commands.
--   * refuse_new_rows_for_suspended_studio: no new appointment, waitlist entry or waitlist
--     invitation for a suspended studio by ANY role, service_role included (public booking, portal
--     rebook and the waitlist commands all run as service_role behind application checks).
--   * claim_waitlist_batch_items: queued waitlist invitations of a suspended studio stay queued
--     (not claimed, no attempt spent) and resume on restore.
-- Application-side enforcement (public booking, client links, reminders, Google sync, calendar
-- feed, desk) is listed in tests/source-guards/studio-suspension-enforcement.test.ts.
begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. State
-- ---------------------------------------------------------------------------
-- Null: active. Non-null: suspended since this time. Written only by set_studio_suspension
-- (studios_suspension_guard). No column comment: public.studios carries an approved comment
-- inventory (0205, tests/db/new-studio-admission-default.db.test.ts).
alter table public.studios add column if not exists suspended_at timestamptz;

-- ---------------------------------------------------------------------------
-- 2. Audit record
-- ---------------------------------------------------------------------------
create table if not exists public.studio_lifecycle_events (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null,
  studio_name text not null,
  -- action: what was asked for. outcome: what happened. EVERY request is recorded, including one
  -- that changed nothing (already_*), so its request id can never apply later (Codex P2 on #1963).
  action text not null check (action in ('suspended', 'restored')),
  outcome text not null check (outcome in ('suspended', 'restored', 'already_suspended', 'already_active')),
  reason text not null check (char_length(btrim(reason)) between 3 and 1000),
  actor_user_id uuid not null,
  actor_email text not null check (char_length(btrim(actor_email)) between 3 and 320),
  request_id uuid not null unique,
  created_at timestamptz not null default now()
);

create index if not exists studio_lifecycle_events_studio_idx
  on public.studio_lifecycle_events (studio_id, created_at desc);

comment on table public.studio_lifecycle_events is
  'HON-83/0554. Append-only record of studio suspend/restore: who, when, why. No FK to studios so it survives a later permanent deletion. Written only by set_studio_suspension; read by the admin studio page through service_role.';

alter table public.studio_lifecycle_events enable row level security;
revoke all on table public.studio_lifecycle_events from public, anon, authenticated, service_role;
grant select on table public.studio_lifecycle_events to service_role;

-- ---------------------------------------------------------------------------
-- 3. One writer for studios.suspended_at
-- ---------------------------------------------------------------------------
-- Same pattern as studios_admission_mode_guard (0204): a transaction-local permit naming THIS
-- studio, set only inside set_studio_suspension. Without it no role can change the column: not
-- an owner through "studios: owners update", not service_role, not a seed.
create or replace function public.studios_suspension_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.suspended_at is null then
      return new;
    end if;
  elsif new.suspended_at is not distinct from old.suspended_at then
    return new;
  end if;

  if coalesce(current_setting('hone.studio_suspension_studio_id', true), '')
     is distinct from new.id::text then
    raise exception 'studios: suspension has exactly one writer, and this is not it'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all on function public.studios_suspension_guard() from public, anon, authenticated, service_role;

drop trigger if exists studios_suspension_guard on public.studios;
create trigger studios_suspension_guard
  before insert or update on public.studios
  for each row
  execute function public.studios_suspension_guard();

-- ---------------------------------------------------------------------------
-- 4. The command
-- ---------------------------------------------------------------------------
-- Outcomes: suspended | restored | already_suspended | already_active | replayed | not_found.
-- A request id already recorded for this studio and action replays that first answer; reused
-- for anything else it is refused. Checked under the studio row lock, so two concurrent calls
-- with one request id never both write.
create or replace function public.set_studio_suspension(
  p_studio_id uuid,
  p_action text,
  p_reason text,
  p_actor_user_id uuid,
  p_actor_email text,
  p_request_id uuid
)
returns table (outcome text, event_id uuid, suspended_at timestamptz, event_created_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
  v_email text := btrim(coalesce(p_actor_email, ''));
  v_studio record;
  v_prior record;
  v_event record;
begin
  if p_studio_id is null or p_actor_user_id is null or p_request_id is null
     or p_action is null or p_action not in ('suspend', 'restore') then
    raise exception 'Invalid suspension request.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 1000 then
    raise exception 'A reason of 3 to 1000 characters is required.' using errcode = '22023';
  end if;
  if char_length(v_email) < 3 or char_length(v_email) > 320 then
    raise exception 'The acting operator must be named.' using errcode = '22023';
  end if;

  select s.id, s.name, s.suspended_at into v_studio
    from public.studios s where s.id = p_studio_id for update;
  if not found then
    outcome := 'not_found';
    return next;
    return;
  end if;

  select e.id, e.studio_id, e.action, e.created_at into v_prior
    from public.studio_lifecycle_events e where e.request_id = p_request_id;
  if found then
    if v_prior.studio_id is distinct from p_studio_id
       or v_prior.action <> (case p_action when 'suspend' then 'suspended' else 'restored' end) then
      raise exception 'This request id belongs to another change.' using errcode = '22023';
    end if;
    outcome := 'replayed';
    event_id := v_prior.id;
    suspended_at := v_studio.suspended_at;
    event_created_at := v_prior.created_at;
    return next;
    return;
  end if;

  if (p_action = 'suspend' and v_studio.suspended_at is not null)
     or (p_action = 'restore' and v_studio.suspended_at is null) then
    -- Nothing changes, but the request id is recorded: retried after a later change of state it
    -- replays this answer instead of applying.
    insert into public.studio_lifecycle_events
      (studio_id, studio_name, action, outcome, reason, actor_user_id, actor_email, request_id)
    values
      (p_studio_id, v_studio.name, case p_action when 'suspend' then 'suspended' else 'restored' end,
       case p_action when 'suspend' then 'already_suspended' else 'already_active' end,
       v_reason, p_actor_user_id, v_email, p_request_id)
    returning id, created_at into v_event;
    outcome := case p_action when 'suspend' then 'already_suspended' else 'already_active' end;
    event_id := v_event.id;
    suspended_at := v_studio.suspended_at;
    event_created_at := v_event.created_at;
    return next;
    return;
  end if;

  perform set_config('hone.studio_suspension_studio_id', p_studio_id::text, true);
  update public.studios s
     set suspended_at = case p_action when 'suspend' then now() else null end
   where s.id = p_studio_id;
  perform set_config('hone.studio_suspension_studio_id', '', true);

  insert into public.studio_lifecycle_events
    (studio_id, studio_name, action, outcome, reason, actor_user_id, actor_email, request_id)
  values
    (p_studio_id, v_studio.name, case p_action when 'suspend' then 'suspended' else 'restored' end,
     case p_action when 'suspend' then 'suspended' else 'restored' end,
     v_reason, p_actor_user_id, v_email, p_request_id)
  returning id, created_at into v_event;

  outcome := case p_action when 'suspend' then 'suspended' else 'restored' end;
  event_id := v_event.id;
  suspended_at := case p_action when 'suspend' then now() else null end;
  event_created_at := v_event.created_at;
  return next;
end;
$$;

revoke all on function public.set_studio_suspension(uuid, text, text, uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.set_studio_suspension(uuid, text, text, uuid, text, uuid) to service_role;

comment on function public.set_studio_suspension(uuid, text, text, uuid, text, uuid) is
  'HON-83/0554. The only writer of studios.suspended_at and studio_lifecycle_events. Retry-safe by request id. service_role only: the admin action calls it after isAdmin.';

-- ---------------------------------------------------------------------------
-- 5. The signed-in user's own suspended studios
-- ---------------------------------------------------------------------------
create or replace function public.my_suspended_studios()
returns table (studio_id uuid, studio_name text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select s.id, s.name
    from public.studios s
   where s.suspended_at is not null
     and auth.uid() is not null
     and (exists (select 1 from public.practitioners p
                   where p.studio_id = s.id and p.user_id = auth.uid() and p.active)
       or exists (select 1 from public.studio_receptionists r
                   where r.studio_id = s.id and r.user_id = auth.uid() and r.active))
   order by s.name, s.id;
$$;

revoke all on function public.my_suspended_studios() from public, anon, authenticated, service_role;
grant execute on function public.my_suspended_studios() to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Membership helpers refuse a suspended studio
-- ---------------------------------------------------------------------------
-- Same signatures, owners and grants (create or replace keeps grants). The added clause is the
-- only change in each body.
create or replace function public.is_studio_member(target_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.practitioners
    where studio_id = target_studio_id
      and user_id = auth.uid()
      and active = true
  )
  and not exists (
    select 1 from public.studios s
    where s.id = target_studio_id and s.suspended_at is not null
  );
$$;

create or replace function public.is_studio_owner(target_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.practitioners
    where studio_id = target_studio_id
      and user_id = auth.uid()
      and active = true
      and role = 'owner'
  )
  and not exists (
    select 1 from public.studios s
    where s.id = target_studio_id and s.suspended_at is not null
  );
$$;

create or replace function public.session_actor_practitioner(
  p_studio_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'An authenticated practitioner is required.'
      using errcode = 'check_violation';
  end if;

  select p.id into v_id
    from public.practitioners p
   where p.studio_id = p_studio_id
     and p.user_id = auth.uid()
     and p.active = true
     and not exists (
       select 1 from public.studios s
       where s.id = p_studio_id and s.suspended_at is not null
     );

  if v_id is null then
    raise exception 'Inactive practitioners cannot edit sessions.'
      using errcode = 'check_violation';
  end if;

  return v_id;
end;
$$;

create or replace function public.own_practitioner_in_studio(p_studio_id uuid)
returns uuid
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select p.id
    from public.practitioners p
   where p.user_id = auth.uid()
     and p.studio_id = p_studio_id
     and p.active = true
     and not exists (
       select 1 from public.studios s
       where s.id = p_studio_id and s.suspended_at is not null
     );
$$;

create or replace function public.receptionist_actor_id(p_studio_id uuid)
returns uuid
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select sr.id
    from public.studio_receptionists sr
   where sr.studio_id = p_studio_id
     and sr.user_id = auth.uid()
     and sr.active
     and not exists (
       select 1 from public.studios s
       where s.id = p_studio_id and s.suspended_at is not null
     )
   limit 1;
$$;

-- ---------------------------------------------------------------------------
-- 7. No new appointment, waitlist entry or invitation for a suspended studio
-- ---------------------------------------------------------------------------
create or replace function public.refuse_new_rows_for_suspended_studio()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if exists (select 1 from public.studios s where s.id = new.studio_id and s.suspended_at is not null) then
    raise exception 'studio_suspended: % refuses new rows while the studio is suspended', tg_table_name
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.refuse_new_rows_for_suspended_studio() from public, anon, authenticated, service_role;

drop trigger if exists appointments_refuse_suspended_studio on public.appointments;
create trigger appointments_refuse_suspended_studio
  before insert on public.appointments
  for each row execute function public.refuse_new_rows_for_suspended_studio();

drop trigger if exists new_client_waitlist_entries_refuse_suspended_studio on public.new_client_waitlist_entries;
create trigger new_client_waitlist_entries_refuse_suspended_studio
  before insert on public.new_client_waitlist_entries
  for each row execute function public.refuse_new_rows_for_suspended_studio();

drop trigger if exists new_client_waitlist_invitations_refuse_suspended_studio on public.new_client_waitlist_invitations;
create trigger new_client_waitlist_invitations_refuse_suspended_studio
  before insert on public.new_client_waitlist_invitations
  for each row execute function public.refuse_new_rows_for_suspended_studio();

-- ---------------------------------------------------------------------------
-- 8. Queued waitlist invitations of a suspended studio stay queued
-- ---------------------------------------------------------------------------
-- 0363 body; the only change is the suspension clause in the studio round-robin, so a suspended
-- studio's pending items are not claimed (no lease, no attempt) and resume on restore.
create or replace function public.claim_waitlist_batch_items(p_per_studio integer, p_total integer, p_lease_seconds integer, p_batch_id uuid default null, p_actor_user_id uuid default null)
returns table (item_id uuid, batch_id uuid, studio_id uuid, entry_id uuid, actor_user_id uuid, service_id uuid,
               start_date date, end_date date, allowed_weekdays smallint[], ttl_hours integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_studio uuid; v_left integer; v_take integer; v_rec record; v_batch_studio uuid; v_code text;
begin
  if p_per_studio is null or p_per_studio < 1 or p_total is null or p_total < 1 or p_lease_seconds is null or p_lease_seconds < 5 then return; end if;
  -- SCOPED CLAIM (the owner's own first rounds): with a batch id, ONLY that batch's items are claimed, and only for an owner of the batch's studio
  -- (the actor is resolved through the batch's own studio, never taken from the caller). Nothing of another studio or batch is claimed or leased.
  -- Without a batch id this is the cron's round-robin over every studio.
  if p_batch_id is not null then
    if p_actor_user_id is null then return; end if;
    select b.studio_id into v_batch_studio from public.waitlist_invitation_batches b where b.id = p_batch_id;
    if v_batch_studio is null then return; end if;
    select r.code into v_code from public.new_client_waitlist_resolve_owner(v_batch_studio, p_actor_user_id) r;
    if v_code is distinct from 'ok' then return; end if;
  end if;
  -- AN ISSUED ITEM NOBODY SETTLED within the lease (the worker died between the issue and the delivery answer) becomes UNKNOWN, never claimable:
  -- whether the message left is not known, so it is not sent again by itself.
  -- The rows are picked in id order with FOR UPDATE SKIP LOCKED first, so two overlapping claim calls never wait on each other's rows (no 40P01).
  update public.waitlist_invitation_batch_items u set state = 'unknown', reason_class = 'delivery_unconfirmed', settled_at = pg_catalog.clock_timestamp()
   where u.id in (select x.id from public.waitlist_invitation_batch_items x
                   where x.state = 'issued' and (p_batch_id is null or x.batch_id = p_batch_id) and x.issued_at < pg_catalog.clock_timestamp() - make_interval(secs => p_lease_seconds)
                   order by x.id for update skip locked);
  v_left := p_total;
  for v_studio in
    select x.studio_id from (
      select i.studio_id, min(b.confirmed_at) as oldest
        from public.waitlist_invitation_batch_items i join public.waitlist_invitation_batches b on b.id = i.batch_id
       where (i.state = 'pending' or (i.state = 'claimed' and i.invitation_id is null and i.claimed_at < pg_catalog.clock_timestamp() - make_interval(secs => p_lease_seconds)))
         and (p_batch_id is null or i.batch_id = p_batch_id)
         and not exists (select 1 from public.studios s where s.id = i.studio_id and s.suspended_at is not null)
       group by i.studio_id) x order by x.oldest, x.studio_id
  loop
    exit when v_left <= 0;
    v_take := least(p_per_studio, v_left);
    for v_rec in
      with picked as (
        select i.id from public.waitlist_invitation_batch_items i join public.waitlist_invitation_batches b on b.id = i.batch_id
         where i.studio_id = v_studio and (p_batch_id is null or i.batch_id = p_batch_id)
           and (i.state = 'pending' or (i.state = 'claimed' and i.invitation_id is null and i.claimed_at < pg_catalog.clock_timestamp() - make_interval(secs => p_lease_seconds)))
         order by b.confirmed_at, i.id limit v_take for update of i skip locked),
      upd as (
        update public.waitlist_invitation_batch_items i set state = 'claimed', claimed_at = pg_catalog.clock_timestamp()
          from picked where i.id = picked.id returning i.id as uid, i.batch_id as ubatch, i.studio_id as ustudio, i.entry_id as uentry)
      select upd.uid, upd.ubatch, upd.ustudio, upd.uentry, b.confirmed_by_user_id as uactor, b.service_id as usvc,
             b.start_date as ustart, b.end_date as uend, b.allowed_weekdays as uwd, b.ttl_hours as uttl
        from upd join public.waitlist_invitation_batches b on b.id = upd.ubatch
    loop
      item_id := v_rec.uid; batch_id := v_rec.ubatch; studio_id := v_rec.ustudio; entry_id := v_rec.uentry; actor_user_id := v_rec.uactor;
      service_id := v_rec.usvc; start_date := v_rec.ustart; end_date := v_rec.uend; allowed_weekdays := v_rec.uwd; ttl_hours := v_rec.uttl;
      return next;
      v_left := v_left - 1;
    end loop;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 9. Every other membership-resolving command refuses a suspended studio
-- ---------------------------------------------------------------------------
-- Codex P1 on #1963: some security-definer commands resolve the caller's membership themselves
-- instead of through the helpers in section 6. Each now asks one shared question first. The list
-- is the one tests/db/studio-suspension-callable-surface.db.test.ts proves complete: it calls
-- every function a signed-in person can execute, as a suspended studio's owner, and requires a
-- refusal from every one that served the owner while the studio was active.
create or replace function public.studio_is_suspended(p_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (select 1 from public.studios s where s.id = p_studio_id and s.suspended_at is not null);
$$;

create or replace function public.assert_studio_not_suspended(p_studio_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if public.studio_is_suspended(p_studio_id) then
    raise exception 'This studio is suspended.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.studio_is_suspended(uuid) from public, anon, authenticated, service_role;
revoke all on function public.assert_studio_not_suspended(uuid) from public, anon, authenticated, service_role;

-- The bodies below are the live definitions, unchanged except for the one marked guard line.
-- calendar_connection_outbound_ready is the Google claim's eligibility predicate (0125): a
-- suspended studio's jobs are not claimed and a stale one is released with its attempt restored,
-- so they stay queued and resume on restore (Codex P2 on #1963).

-- assert_session_studio_for_actor: 0167_session_write_commands.sql body, plus the 0554 suspension guard.
create or replace function public.assert_session_studio_for_actor(
  p_session_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
begin
  perform public.assert_studio_not_suspended((select s.studio_id from public.sessions s where s.id = p_session_id)); -- 0554 (HON-83)
  if auth.uid() is null then
    raise exception 'An authenticated practitioner is required.'
      using errcode = 'check_violation';
  end if;

  select s.studio_id into v_studio_id
    from public.sessions s
   where s.id = p_session_id
     and exists (
       select 1
         from public.practitioners p
        where p.studio_id = s.studio_id
          and p.user_id = auth.uid()
          and p.active = true
     );

  if v_studio_id is null then
    raise exception 'Session not found or not writable by this practitioner.'
      using errcode = 'check_violation';
  end if;

  return v_studio_id;
end;
$$;

-- assert_session_writable: 0166_session_block_electrolysis_commands.sql body, plus the 0554 suspension guard.
create or replace function public.assert_session_writable(
  p_session_id uuid,
  p_client_id  uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_client_id uuid;
begin
  perform public.assert_studio_not_suspended((select s.studio_id from public.sessions s where s.id = p_session_id)); -- 0554 (HON-83)
  if auth.uid() is null then
    raise exception 'An authenticated practitioner is required.'
      using errcode = 'check_violation';
  end if;

  select s.studio_id, s.client_id
    into v_studio_id, v_client_id
    from public.sessions s
   where s.id = p_session_id
     and exists (
       select 1
         from public.practitioners p
        where p.studio_id = s.studio_id
          and p.user_id = auth.uid()
          and p.active = true
     );

  if v_studio_id is null then
    -- Covers: no such session, a session in another studio, and a caller who
    -- is not an active practitioner of it. Deliberately one message.
    raise exception 'Session not found or not writable by this practitioner.'
      using errcode = 'check_violation';
  end if;

  if p_client_id is null or p_client_id is distinct from v_client_id then
    raise exception 'Session does not belong to that client.'
      using errcode = 'check_violation';
  end if;

  return v_studio_id;
end;
$$;

-- create_block_with_initial_setup: 0223_machine_inventory_and_setup_readings.sql body, plus the 0554 suspension guard.
create or replace function public.create_block_with_initial_setup(
  p_session_id                     uuid,
  p_client_id                      uuid,
  p_block                          jsonb,
  p_block_extra                    jsonb,
  p_areas                          jsonb,
  p_with_entry                     boolean,
  p_area                           text,
  p_areas_list                     text[],
  p_probe_size                     text,
  p_probe_lot_id                   uuid,
  p_mode                           text,
  p_pulse_count                    integer,
  p_pulse_delay_seconds            numeric,
  p_comments                       text,
  p_observation_chips              jsonb,
  p_apilus_modality                text,
  p_energy_level                   integer,
  p_minutes_performed              integer,
  p_probe_type                     text,
  p_machine_frequency              text,
  p_hairs_treated                  integer,
  p_galvanic_ma                    numeric,
  p_galvanic_duration_seconds      integer,
  p_thermolysis_intensity_percent  integer,
  p_thermolysis_duration_seconds   numeric,
  p_units_of_lye                   numeric,
  -- The machine settings half. Null/empty means "no settings to record",
  -- which is a valid save.
  p_studio_machine_id              uuid,
  p_setup_mode_key                 text,
  p_setup_idempotency_key          text,
  p_setup_groups                   jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_block_id uuid;
  v_entry_id uuid;
  v_setup jsonb := null;
  v_studio uuid;
  v_key text;
  v_digest text;
  v_claim record;
  v_submission_id uuid;
  v_groups integer;
  v_readings integer;
begin
  perform public.assert_studio_not_suspended((select s.studio_id from public.sessions s where s.id = p_session_id)); -- 0554 (HON-83)
  -- PAYLOAD SHAPE FIRST, BEFORE THE CLAIM AND BEFORE THE BLOCK EXISTS
  -- (Codex, #860 4301531156).
  --
  -- The settings write below was guarded by `jsonb_typeof(...) = 'array'`,
  -- so a non-null payload of any other shape - an object, a string, a
  -- number, JSON `null` - SILENTLY SKIPPED the settings and still committed
  -- the treatment area. That is exactly the half-saved state this atomic
  -- command exists to remove, reached by a malformed call rather than by a
  -- failure. The standalone submission command refuses the same shape
  -- (`p_groups is null or jsonb_typeof(p_groups) <> 'array'`), so the two
  -- write paths disagreed about the same payload.
  --
  -- IT IS CHECKED HERE, not at the write, for a second reason: the claim's
  -- digest a few statements down coerces a non-array to '[]'. Left alone,
  -- a malformed call would also have RECORDED a create claim whose digest
  -- stood for a payload the command then ignored - so a later retry
  -- carrying the correct settings would match the claim and be told it had
  -- already succeeded.
  --
  -- NULL AND '[]' STILL MEAN NO SETUP, which is the one shape distinction
  -- that matters: this command legitimately creates an area with no
  -- settings, whereas the standalone submission has nothing to do without
  -- them and refuses '[]' too.
  if p_setup_groups is not null
     and jsonb_typeof(p_setup_groups) <> 'array' then
    raise exception
      'Settings must be sent as a list of groups.'
      using errcode = 'check_violation';
  end if;

  v_key := btrim(coalesce(p_setup_idempotency_key, ''));

  -- -----------------------------------------------------------------------
  -- THE CLAIM, when the caller supplied a key.
  -- -----------------------------------------------------------------------
  --
  -- NO KEY, NO CLAIM, and that is deliberate rather than a gap: a caller that
  -- supplies none gets exactly the forwarding behaviour this command had
  -- before, which is what `create_block_with_entry` has always done. Only a
  -- caller that can mint one key per save and REUSE it on a retry can be given
  -- idempotence; minting a fresh key per attempt would make every retry a new
  -- save and this table a log of nothing.
  if v_key <> '' then
    -- SHAPE FIRST, because it costs no I/O. The same bound as the
    -- submission's key, for the same reason - a short key collides, and a
    -- colliding key makes a DIFFERENT save look like a retry of this one.
    if length(v_key) < 8 or length(v_key) > 100 then
      raise exception
        'A save needs its own retry key of at least 8 characters.'
        using errcode = 'check_violation';
    end if;

    -- AUTHORIZATION BEFORE DISCLOSURE, exactly as in the submission command.
    -- Answering "does this key already exist on this session" first would tell
    -- a caller with no membership of this studio something about its records.
    -- `create_block_with_entry` asserts this again on its own account; the
    -- duplicate read is the price of not reaching into it, and 0166 stays
    -- frozen.
    v_studio := public.assert_session_writable(p_session_id, p_client_id);

    -- THE WHOLE PAYLOAD, canonicalised then hashed. Every argument the save
    -- would record is in it: a retry that differs in ANY of them is a
    -- different save and must not be answered with this one's ids.
    --
    -- THE KEYS ARE THE PARAMETER NAMES, prefix included, so the digest's
    -- coverage can be checked against the declaration above by reading down
    -- the two lists. It also keeps the model-activation guard satisfied for
    -- the right reason: that guard bans the bare string "apilus" anywhere in
    -- this migration except as `p_apilus_modality`, and a digest key called
    -- 'apilus_modality' tripped it. Naming the key after the parameter is the
    -- fix; carving out an exception in the guard would not have been.
    --
    -- NUMERIC SCALE IS TRIMMED so 120 and 120.0 are the same save. They are
    -- the same number; refusing a retry over a scale difference would be a
    -- definite refusal of a legitimate repeat.
    --
    -- THE SETUP GROUPS ARE ORDERED BY GROUP KEY, the same canonicalisation
    -- `record_treatment_setup_submission` uses, so the same save listed in a
    -- different order still matches.
    v_digest := md5(
      jsonb_build_object(
        'p_block', coalesce(p_block, 'null'::jsonb),
        'p_block_extra', coalesce(p_block_extra, 'null'::jsonb),
        'p_areas', coalesce(p_areas, 'null'::jsonb),
        'p_with_entry', p_with_entry,
        'p_area', p_area,
        'p_areas_list', to_jsonb(p_areas_list),
        'p_probe_size', p_probe_size,
        'p_probe_lot_id', p_probe_lot_id::text,
        'p_mode', p_mode,
        'p_pulse_count', p_pulse_count,
        'p_pulse_delay_seconds', to_jsonb(trim_scale(p_pulse_delay_seconds)),
        'p_comments', p_comments,
        'p_observation_chips', coalesce(p_observation_chips, 'null'::jsonb),
        'p_apilus_modality', p_apilus_modality,
        'p_energy_level', p_energy_level,
        'p_minutes_performed', p_minutes_performed,
        'p_probe_type', p_probe_type,
        'p_machine_frequency', p_machine_frequency,
        'p_hairs_treated', p_hairs_treated,
        'p_galvanic_ma', to_jsonb(trim_scale(p_galvanic_ma)),
        'p_galvanic_duration_seconds', p_galvanic_duration_seconds,
        'p_thermolysis_intensity_percent', p_thermolysis_intensity_percent,
        'p_thermolysis_duration_seconds',
          to_jsonb(trim_scale(p_thermolysis_duration_seconds)),
        'p_units_of_lye', to_jsonb(trim_scale(p_units_of_lye)),
        'p_studio_machine_id', p_studio_machine_id::text,
        'p_setup_mode_key', p_setup_mode_key,
        'p_setup_groups', coalesce(
          (select jsonb_agg(g.value order by (case when g.value ? 'group_key' then '0' else '1' end) || btrim(coalesce(g.value->>'group_key', g.value->>'new_group_ref', ''))) from jsonb_array_elements(case when jsonb_typeof(p_setup_groups) = 'array' then p_setup_groups else '[]'::jsonb end) g),
          '[]'::jsonb
        )
      )::text
    );

    -- SERIALISE THIS SAVE AGAINST ITS OWN RETRIES, keyed on (session, key) so
    -- unrelated saves never wait on each other. Taken BEFORE the lookup, which
    -- is the whole point: the check, the create and the claim have to be one
    -- indivisible step. Without it two concurrent retries both find no claim,
    -- both create an area, and the second dies on the unique constraint - a
    -- 23505 the caller cannot distinguish from a genuine conflict, after the
    -- duplicate area has already been written and rolled back.
    perform pg_advisory_xact_lock(
      hashtextextended(p_session_id::text || ':area-create:' || v_key, 0)
    );

    select c.payload_digest, c.block_id, c.entry_id, c.submission_id
      into v_claim
      from public.treatment_area_create_claims c
     where c.session_id = p_session_id
       and c.idempotency_key = v_key;

    if found then
      -- A KEY REUSED FOR A DIFFERENT SAVE IS A BUG, NOT A RETRY. Its own
      -- sentence, distinguishable from the submission command's, because the
      -- remedy differs: this one means a second treatment area was about to be
      -- created under a used key.
      if v_claim.payload_digest <> v_digest then
        raise exception
          'That retry key was already used to create a different treatment area.'
          using errcode = 'unique_violation';
      end if;

      -- THE ORIGINAL IDS, so a retry after a lost answer can continue rather
      -- than having to be told to go and look. The settings half is rebuilt in
      -- the SAME SHAPE a fresh save returns, counted from what is actually
      -- stored, so a caller cannot tell an absorbed retry from the original
      -- except by `reused`.
      if v_claim.submission_id is null then
        v_setup := null;
      else
        select count(*)::integer into v_groups
          from public.treatment_setup_captures c
         where c.setup_submission_id = v_claim.submission_id;
        select count(*)::integer into v_readings
          from public.treatment_setup_readings r
          join public.treatment_setup_captures c on c.id = r.capture_id
         where c.setup_submission_id = v_claim.submission_id;
        v_setup := jsonb_build_object(
          'submission_id', v_claim.submission_id,
          'groups', v_groups,
          'readings', v_readings,
          'reused', true
        );
      end if;

      return jsonb_build_object(
        'block_id', v_claim.block_id,
        'entry_id', v_claim.entry_id,
        'setup', v_setup,
        -- THE AREA ITSELF was not created by this call, which the caller needs
        -- to know: a confirmation built from this is honest either way, but a
        -- caller counting creations would otherwise count one too many.
        'reused', true
      );
    end if;
  end if;

  -- THE AREA FIRST, through the one command that creates one.
  select c.block_id, c.entry_id
    into v_block_id, v_entry_id
    from public.create_block_with_entry(
    p_session_id                    => p_session_id,
    p_client_id                     => p_client_id,
    p_block                         => p_block,
    p_block_extra                   => p_block_extra,
    p_areas                         => p_areas,
    p_with_entry                    => p_with_entry,
    p_area                          => p_area,
    p_areas_list                    => p_areas_list,
    p_probe_size                    => p_probe_size,
    p_probe_lot_id                  => p_probe_lot_id,
    p_mode                          => p_mode,
    p_pulse_count                   => p_pulse_count,
    p_pulse_delay_seconds           => p_pulse_delay_seconds,
    p_comments                      => p_comments,
    p_observation_chips             => p_observation_chips,
    p_apilus_modality               => p_apilus_modality,
    p_energy_level                  => p_energy_level,
    p_minutes_performed             => p_minutes_performed,
    p_probe_type                    => p_probe_type,
    p_machine_frequency             => p_machine_frequency,
    p_hairs_treated                 => p_hairs_treated,
    p_galvanic_ma                   => p_galvanic_ma,
    p_galvanic_duration_seconds     => p_galvanic_duration_seconds,
    p_thermolysis_intensity_percent => p_thermolysis_intensity_percent,
    p_thermolysis_duration_seconds  => p_thermolysis_duration_seconds,
    p_units_of_lye                  => p_units_of_lye
    ) c;

  if v_block_id is null then
    raise exception 'The treatment area could not be created.'
      using errcode = 'no_data_found';
  end if;

  -- THEN THE SETTINGS, IN THE SAME TRANSACTION. No exception handler, which
  -- is what makes this atomic: a refusal below aborts the whole call and the
  -- block created above rolls back with it. Catching anything here would
  -- reintroduce precisely the half-saved state the command exists to remove.
  if p_setup_groups is not null
     and jsonb_typeof(p_setup_groups) = 'array'
     and jsonb_array_length(p_setup_groups) > 0 then
    v_setup := public.record_treatment_setup_submission(
      v_block_id,
      p_studio_machine_id,
      p_setup_mode_key,
      p_setup_idempotency_key,
      p_setup_groups,
      -- THE ROUTE THIS COMMAND WAS ALREADY GIVEN. It created the block in
      -- `p_session_id` a few statements ago, and the client is the session's
      -- own, so the binding is satisfied by construction here rather than
      -- taken on trust from a caller - this path never had the hole
      -- (Codex, #860 4297032712). It is passed explicitly all the same,
      -- because the callee requires it and a derived value that disagreed
      -- with the block would be a bug worth failing on.
      -- `assert_session_writable(p_session_id, p_client_id)` has already
      -- validated this pair at the top of this command, so these are the
      -- AUTHORIZED ids rather than a re-derivation that could disagree with
      -- the authorization just performed.
      p_session_id,
      p_client_id
    );
  end if;

  -- THE RECEIPT, written LAST and inside this same transaction.
  --
  -- LAST because `block_id` is NOT NULL and a claim that cannot name its block
  -- answers nothing on a retry. Safe because the advisory lock above - not
  -- this insert - is what serialises a save against its own retries: no other
  -- caller can be between the lookup and here with the same (session, key).
  --
  -- AND IF ANYTHING ABOVE RAISED, THIS NEVER RUNS AND THE CLAIM DOES NOT
  -- EXIST, which is correct rather than unfortunate: nothing was recorded, so
  -- a later attempt with the same key SHOULD be a fresh save rather than being
  -- answered with ids that no longer point at anything.
  if v_key <> '' then
    insert into public.treatment_area_create_claims (
      studio_id, session_id, idempotency_key, payload_digest,
      block_id, entry_id, submission_id, claimed_by_practitioner_id
    )
    values (
      v_studio, p_session_id, v_key, v_digest,
      v_block_id, v_entry_id,
      nullif(v_setup->>'submission_id', '')::uuid,
      (select p.id from public.practitioners p
        where p.studio_id = v_studio and p.user_id = auth.uid()
          and p.active = true
        limit 1)
    );
  end if;

  return jsonb_build_object(
    'block_id', v_block_id,
    'entry_id', v_entry_id,
    -- NULL when nothing was entered, which the caller must be able to tell
    -- apart from a save that recorded zero readings.
    'setup', v_setup,
    -- FALSE, not absent: a caller reading this field must not have to treat
    -- "missing" as "fresh", because the absorbed branch above returns true.
    'reused', false
  );
end;
$$;

-- create_laser_entry: 0164_clean_entry_create_commands.sql body, plus the 0554 suspension guard.
create or replace function public.create_laser_entry(
  p_session_id        uuid,
  p_client_id         uuid,
  p_zone              text,
  p_session_number    integer,
  p_equipment_params  jsonb,
  p_observation_notes text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_client_id uuid;
  v_entry_id  uuid;
begin
  perform public.assert_studio_not_suspended((select s.studio_id from public.sessions s where s.id = p_session_id)); -- 0554 (HON-83)
  if auth.uid() is null then
    raise exception 'An authenticated practitioner is required.'
      using errcode = 'check_violation';
  end if;

  select s.studio_id, s.client_id
    into v_studio_id, v_client_id
    from public.sessions s
   where s.id = p_session_id
     and exists (
       select 1
         from public.practitioners p
        where p.studio_id = s.studio_id
          and p.user_id = auth.uid()
          and p.active = true
     );

  if v_studio_id is null then
    raise exception 'Session not found or not writable by this practitioner.'
      using errcode = 'check_violation';
  end if;

  if p_client_id is null or p_client_id is distinct from v_client_id then
    raise exception 'Session does not belong to that client.'
      using errcode = 'check_violation';
  end if;

  insert into public.laser_entries (
    session_id, zone, session_number, equipment_params, observation_notes
  )
  values (
    p_session_id, p_zone, p_session_number, p_equipment_params,
    p_observation_notes
  )
  returning id into v_entry_id;

  return v_entry_id;
end;
$$;

-- soft_delete_session: 0167_session_write_commands.sql body, plus the 0554 suspension guard.
create or replace function public.soft_delete_session(
  p_session_id uuid,
  p_client_id  uuid,
  p_reason     text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id    uuid;
  v_practitioner uuid;
  v_id           uuid;
begin
  perform public.assert_studio_not_suspended((select s.studio_id from public.sessions s where s.id = p_session_id)); -- 0554 (HON-83)
  if p_reason is null or length(btrim(p_reason)) < 10 then
    raise exception 'Reason must be at least 10 characters.' using errcode = 'check_violation';
  end if;

  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);

  select p.id into v_practitioner
    from public.practitioners p
   where p.studio_id = v_studio_id
     and p.user_id = auth.uid()
     and p.active = true;

  if v_practitioner is null then
    raise exception 'Inactive practitioners cannot delete sessions.'
      using errcode = 'check_violation';
  end if;

  update public.sessions s
     set deleted_at    = now(),
         deleted_by    = v_practitioner,
         delete_reason = btrim(p_reason)
   where s.id = p_session_id
     and s.studio_id = v_studio_id
     and s.deleted_at is null
  returning s.id into v_id;

  if v_id is null then
    raise exception 'This session has already been removed.' using errcode = 'check_violation';
  end if;

  return v_id;
end;
$$;

-- soft_delete_session_area: 0123_soft_delete_session_area.sql body, plus the 0554 suspension guard.
create or replace function public.soft_delete_session_area(
  p_session_id uuid,
  p_block_id uuid,
  p_reason text
) returns table (entries_removed integer, images_removed integer)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_studio uuid;
  v_status text;
  v_actor uuid;
  v_area_label text;
  v_entries integer := 0;
  v_images integer := 0;
begin
  perform public.assert_studio_not_suspended((select s.studio_id from public.sessions s where s.id = p_session_id)); -- 0554 (HON-83)
  -- Lock the area (block) joined to its session; derive studio + status + a
  -- human area label from the row. is_studio_member(auth.uid()) enforces tenancy.
  select b.studio_id,
         s.record_status,
         coalesce(
           nullif(btrim(
             coalesce(b.primary_area, '') || ' ' ||
             coalesce(b.side, '') || ' ' ||
             coalesce(b.custom_area_detail, '')
           ), ''),
           b.block_name,
           'area'
         )
    into v_studio, v_status, v_area_label
  from public.session_blocks b
  join public.sessions s on s.id = b.session_id
  where b.id = p_block_id
    and b.session_id = p_session_id
    and b.deleted_at is null
    and public.is_studio_member(b.studio_id)
  for update of b;
  if not found then
    raise exception 'Treatment area not found or not editable' using errcode = 'check_violation';
  end if;

  -- The actor must be an active practitioner in this studio.
  select p.id into v_actor
  from public.practitioners p
  where p.user_id = auth.uid()
    and p.studio_id = v_studio
    and p.active = true
  limit 1;
  if v_actor is null then
    raise exception 'Caller is not an active practitioner in this studio' using errcode = 'check_violation';
  end if;

  -- Finalized / void clinical records are immutable — never removed here.
  if v_status in ('finalized', 'void') then
    raise exception 'Finalized records cannot be edited' using errcode = 'check_violation';
  end if;

  if p_reason is null or length(btrim(p_reason)) < 10 then
    raise exception 'A reason of at least 10 characters is required' using errcode = 'check_violation';
  end if;

  -- 1) Soft-delete the AREA (block).
  update public.session_blocks
     set deleted_at = now(), deleted_by = v_actor, delete_reason = btrim(p_reason)
   where id = p_block_id and deleted_at is null;

  -- 2) Soft-delete its block-scoped electrolysis passes (triad).
  update public.electrolysis_entries
     set deleted_at = now(), deleted_by = v_actor,
         delete_reason = 'Area removed: ' || btrim(p_reason)
   where block_id = p_block_id and deleted_at is null;
  get diagnostics v_entries = row_count;

  -- 3) Soft-delete its block-scoped treatment images (no delete_reason column).
  update public.treatment_images
     set deleted_at = now(), deleted_by = v_actor
   where session_block_id = p_block_id and deleted_at is null;
  get diagnostics v_images = row_count;

  -- 4) Explicit audit event (in addition to the per-row triad above).
  insert into public.session_audit
    (session_id, edited_by_practitioner_id, field, old_value, new_value)
  values
    (p_session_id, v_actor, 'area_removed', v_area_label, btrim(p_reason));

  return query select v_entries, v_images;
end;
$$;

-- soft_delete_session_block: 0166_session_block_electrolysis_commands.sql body, plus the 0554 suspension guard.
create or replace function public.soft_delete_session_block(
  p_session_id uuid,
  p_client_id  uuid,
  p_block_id   uuid,
  p_reason     text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id      uuid;
  v_practitioner_id uuid;
  v_id             uuid;
begin
  perform public.assert_studio_not_suspended((select s.studio_id from public.sessions s where s.id = p_session_id)); -- 0554 (HON-83)
  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);

  -- deleted_by is DERIVED from auth.uid(), never accepted from the caller, so
  -- a removal cannot be attributed to another practitioner.
  select p.id into v_practitioner_id
    from public.practitioners p
   where p.studio_id = v_studio_id
     and p.user_id = auth.uid()
     and p.active = true;

  if v_practitioner_id is null then
    raise exception 'Inactive practitioners cannot remove blocks.'
      using errcode = 'check_violation';
  end if;

  update public.session_blocks b
     set deleted_at = now(),
         deleted_by = v_practitioner_id,
         delete_reason = p_reason
   where b.id = p_block_id
     and b.session_id = p_session_id
     and b.studio_id = v_studio_id
     and b.deleted_at is null
  returning b.id into v_id;

  if v_id is null then
    raise exception 'Block does not belong to this session.'
      using errcode = 'check_violation';
  end if;

  return v_id;
end;
$$;

-- discard_client_note_draft: 0399_client_note_drafts.sql body, plus the 0554 suspension guard.
create or replace function public.discard_client_note_draft(
  p_studio_id uuid,
  p_client_id uuid,
  p_kind text,
  p_target text,
  p_generation uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_practitioner uuid;
  v_n integer;
begin
  perform public.assert_studio_not_suspended(p_studio_id); -- 0554 (HON-83)
  select p.id into v_practitioner
  from public.practitioners p
  where p.studio_id = p_studio_id and p.user_id = (select auth.uid()) and p.active
    and public.is_studio_member(p_studio_id);
  if v_practitioner is null or p_generation is null then
    return false;
  end if;
  update public.client_note_drafts d
     set fields = null, revision = d.revision + 1, writer = null,
         ended_generation = d.generation, ended_generations = public.client_note_draft_remember_ended(d.ended_generations, d.generation, null),
         generation = null, cleared_at = pg_catalog.now()
   where d.practitioner_id = v_practitioner and d.client_id = p_client_id
     and d.studio_id = p_studio_id and d.kind = p_kind and d.target = p_target
     and d.cleared_at is null and d.generation = p_generation;
  get diagnostics v_n = row_count;
  if v_n > 0 then
    return true;
  end if;
  return not exists (
    select 1 from public.client_note_drafts d
    where d.practitioner_id = v_practitioner and d.client_id = p_client_id
      and d.studio_id = p_studio_id and d.kind = p_kind and d.target = p_target
      and d.cleared_at is null and d.generation is distinct from p_generation
      and not (p_generation = any(d.ended_generations))
  );
end;
$$;

-- edit_client_pinned_note: 0254_perm_hon44_role_enforcement.sql body, plus the 0554 suspension guard.
create or replace function public.edit_client_pinned_note(
  p_studio_id     uuid,
  p_client_id     uuid,
  p_note_id       uuid,
  p_original_text text,
  p_text          text
) returns boolean
language plpgsql
security definer
set search_path = ''
set lock_timeout = '5s'
as $$
declare
  v_actor uuid;
  v_role  text;
  v_rows  integer;
begin
  perform public.assert_studio_not_suspended(p_studio_id); -- 0554 (HON-83)
  if p_studio_id is null or p_client_id is null or p_note_id is null
     or p_original_text is null or p_text is null then
    return false;
  end if;
  if pg_catalog.length(p_text) < 1 or pg_catalog.length(p_text) > 200 then
    return false;
  end if;

  -- The caller is derived from auth.uid() and the NAMED studio, never supplied.
  -- No row, an inactive row, or no session all answer false, the same answer a
  -- missing or stale note gets, so nothing about who wrote a caution is disclosed.
  select p.id, p.role into v_actor, v_role
    from public.practitioners p
   where p.user_id = auth.uid()
     and p.studio_id = p_studio_id
     and p.active is true;
  if v_actor is null then
    return false;
  end if;

  update public.client_pinned_notes n
     set text = p_text
   where n.id = p_note_id
     and n.studio_id = p_studio_id
     and n.client_id = p_client_id
     and n.text = p_original_text
     and (v_role = 'owner' or n.created_by_practitioner_id = v_actor);
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return false;
  end if;

  insert into public.audit_logs (studio_id, actor_id, action, entity_type, entity_id, metadata)
  values (p_studio_id, v_actor, 'pinned_note_edited', 'client_pinned_note', p_note_id,
          pg_catalog.jsonb_build_object('client_id', p_client_id));
  return true;
end;
$$;

-- edit_studio_portal_presentation: 0553_stale_save_hn409.sql body, plus the 0554 suspension guard.
create or replace function public.edit_studio_portal_presentation(
  p_studio_id uuid, p_revision integer, p_operation text, p_draft jsonb default null
) returns integer
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  next_revision integer;
begin
  perform public.assert_studio_not_suspended(p_studio_id); -- 0554 (HON-83)
  -- Lock the active membership against concurrent demotion or retirement until the write commits.
  perform 1 from public.practitioners p
    where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.role = 'owner' and p.active
    for share;
  if not found then raise exception 'Owner access required' using errcode = '42501'; end if;

  if p_operation is null or p_operation not in ('save', 'publish', 'classic')
     or p_revision is null or p_revision < 0 then
    raise exception 'Invalid portal change' using errcode = '22023';
  end if;
  if p_operation = 'save' or (p_operation = 'classic' and p_revision = 0) then
    if p_draft is null or jsonb_typeof(p_draft) <> 'object' or octet_length(p_draft::text) > 32768
       or (jsonb_typeof(p_draft->'ownerName') = 'string' and length(p_draft->>'ownerName') <= 80) is not true
       or (jsonb_typeof(p_draft->'welcomeHeading') = 'string' and length(p_draft->>'welcomeHeading') <= 120 and length(btrim(p_draft->>'welcomeHeading')) > 0) is not true
       or (jsonb_typeof(p_draft->'welcomeMessage') = 'string' and length(p_draft->>'welcomeMessage') <= 600) is not true
       or jsonb_typeof(p_draft->'sections') is distinct from 'array' then
      raise exception 'Invalid portal copy' using errcode = '22023';
    end if;
    if jsonb_array_length(p_draft->'sections') <> 6
       or (select count(distinct s->>'id') from jsonb_array_elements(p_draft->'sections') s) <> 6
       or exists (select 1 from jsonb_array_elements(p_draft->'sections') s where
         (s->>'id' in ('appointments','tasks','booking','care','records','payment') and
          jsonb_typeof(s->'visible') = 'boolean' and jsonb_typeof(s->'title') = 'string' and
          length(s->>'title') <= 120 and length(btrim(s->>'title')) > 0 and jsonb_typeof(s->'description') = 'string'
          and length(s->>'description') <= 600) is not true) then
      raise exception 'Invalid portal sections' using errcode = '22023';
    end if;
  elsif p_draft is not null then
    raise exception 'Unexpected draft' using errcode = '22023';
  end if;

  if p_revision = 0 and p_operation in ('save', 'classic') then
    insert into public.studio_portal_presentations(studio_id, revision, draft, classic)
      values (p_studio_id, 1, p_draft, p_operation = 'classic') on conflict (studio_id) do nothing
      returning revision into next_revision;
  else
    update public.studio_portal_presentations
       set draft = case when p_operation = 'save' then p_draft else draft end,
           published = case p_operation when 'publish' then draft when 'classic' then null else published end,
           classic = case p_operation when 'publish' then false when 'classic' then true else classic end,
           revision = revision + 1
     where studio_id = p_studio_id and revision = p_revision
     returning revision into next_revision;
  end if;
  if next_revision is null then
    raise exception 'The portal settings have changed' using errcode = 'HN409';
  end if;
  return next_revision;
end;
$$;

-- report_delivery_concern: 0221_delivery_concerns_and_purposes.sql body, plus the 0554 suspension guard.
create or replace function public.report_delivery_concern(
  p_studio_id      uuid,
  p_appointment_id uuid,
  p_channel        text,
  p_purpose        text
) returns table (
  result         text,
  concern_id     uuid,
  ledger_status  text
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_reporter uuid;
  v_status   text;
  v_email    uuid;
  v_sms      uuid;
  v_id       uuid;
begin
  perform public.assert_studio_not_suspended(p_studio_id); -- 0554 (HON-83)
  if auth.uid() is null
     or p_studio_id is null
     or not public.is_studio_owner(p_studio_id) then
    raise exception 'not the owner of this studio' using errcode = '42501';
  end if;

  if p_appointment_id is null or p_channel is null or p_purpose is null
     or p_channel not in ('email', 'sms')
     or (p_channel = 'email' and p_purpose not in (
           'appointment_confirmation', 'appointment_reminder_24h', 'appointment_reminder_2h',
           'appointment_cancellation', 'appointment_postcare'))
     or (p_channel = 'sms' and p_purpose not in (
           'appointment_confirmation', 'appointment_reminder_24h', 'appointment_reminder_2h')) then
    return query select 'invalid_input'::text, null::uuid, null::text;
    return;
  end if;

  if not exists (
    select 1 from public.appointments a
     where a.id = p_appointment_id and a.studio_id = p_studio_id
  ) then
    return query select 'not_found'::text, null::uuid, null::text;
    return;
  end if;

  select p.id into v_reporter
    from public.practitioners p
   where p.studio_id = p_studio_id
     and p.user_id = auth.uid()
     and p.active
     and p.role = 'owner'
   limit 1;

  -- The latest attempt the ledger holds for this appointment, channel and
  -- purpose, and what it said. `no_record` when there is none: the message may
  -- predate the ledger, or never have been attempted.
  if p_channel = 'email' then
    select m.id, m.status into v_email, v_status
      from public.email_outbound_messages m
     where m.appointment_id = p_appointment_id
       and m.studio_id = p_studio_id
       and m.purpose = p_purpose
     order by m.claimed_at desc
     limit 1;
  else
    select m.id, m.status into v_sms, v_status
      from public.sms_outbound_messages m
     where m.appointment_id = p_appointment_id
       and m.studio_id = p_studio_id
       and m.purpose = p_purpose
     order by m.claimed_at desc
     limit 1;
  end if;

  insert into public.delivery_concerns
    (studio_id, appointment_id, channel, purpose, ledger_status_at_report,
     email_message_id, sms_message_id, reported_by_practitioner_id)
  values
    (p_studio_id, p_appointment_id, p_channel, p_purpose, coalesce(v_status, 'no_record'),
     v_email, v_sms, v_reporter)
  on conflict (appointment_id, channel, purpose) where state = 'open' do nothing
  returning id into v_id;

  if v_id is null then
    select c.id, c.ledger_status_at_report into v_id, v_status
      from public.delivery_concerns c
     where c.appointment_id = p_appointment_id
       and c.channel = p_channel
       and c.purpose = p_purpose
       and c.state = 'open';
    return query select 'already_open'::text, v_id, v_status;
    return;
  end if;

  return query select 'reported'::text, v_id, coalesce(v_status, 'no_record');
end;
$$;

-- save_client_note_draft: 0399_client_note_drafts.sql body, plus the 0554 suspension guard.
create or replace function public.save_client_note_draft(
  p_studio_id uuid,
  p_client_id uuid,
  p_kind text,
  p_target text,
  p_fields jsonb,
  p_expected_revision integer,
  p_writer uuid,
  p_generation uuid
)
returns table (status text, revision integer, fields jsonb, updated_at timestamptz, generation uuid)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_practitioner uuid;
  v_row public.client_note_drafts%rowtype;
  v_try integer := 0;
begin
  perform public.assert_studio_not_suspended(p_studio_id); -- 0554 (HON-83)
  if (select auth.uid()) is null then
    return query select 'refused'::text, 0, '{}'::jsonb, null::timestamptz, null::uuid;
    return;
  end if;
  select p.id into v_practitioner
  from public.practitioners p
  where p.studio_id = p_studio_id and p.user_id = (select auth.uid()) and p.active
    and public.is_studio_member(p_studio_id);
  if v_practitioner is null
     or not exists (select 1 from public.clients c where c.id = p_client_id and c.studio_id = p_studio_id) then
    return query select 'refused'::text, 0, '{}'::jsonb, null::timestamptz, null::uuid;
    return;
  end if;
  -- The switch comes AFTER the membership check, so a non-member always gets 'refused' and never learns whether a studio has drafts on.
  -- Nothing is stored for a studio that is not enabled. Closed code, no side effect.
  if not exists (select 1 from public.client_note_draft_enabled_studios e where e.studio_id = p_studio_id) then
    return query select 'disabled'::text, 0, '{}'::jsonb, null::timestamptz, null::uuid;
    return;
  end if;
  if p_expected_revision is null or p_expected_revision < 0 or p_generation is null then
    raise exception 'invalid draft write' using errcode = 'invalid_parameter_value';
  end if;

  -- A revise target that already has its revision can no longer be drafted against. Returns NO text and touches no row.
  if p_kind <> 'budget' and p_target <> 'new'
     and exists (select 1 from public.client_clinical_notes n where n.supersedes_note_id = p_target::uuid) then
    return query select 'cleared'::text, 0, '{}'::jsonb, null::timestamptz, null::uuid;
    return;
  end if;

  -- An expired row of this key is removed first so it never blocks a new draft. A stale tab that still holds the old row's revision is
  -- stopped by its generation, never by the revision, so reusing a revision number here cannot let it overwrite.
  delete from public.client_note_drafts d
  where d.practitioner_id = v_practitioner and d.client_id = p_client_id
    and d.kind = p_kind and d.target = p_target and d.expires_at <= pg_catalog.now();

  loop
    v_try := v_try + 1;
    if p_expected_revision = 0 then
      insert into public.client_note_drafts as d (client_id, practitioner_id, studio_id, kind, target, target_note_id, fields, writer, generation)
      values (p_client_id, v_practitioner, p_studio_id, p_kind, p_target,
              case when p_target ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p_target::uuid end,
              p_fields, p_writer, p_generation)
      on conflict (practitioner_id, client_id, kind, target) do nothing
      returning * into v_row;
      if found then
        return query select 'ok'::text, v_row.revision, v_row.fields, v_row.updated_at, v_row.generation;
        return;
      end if;
      -- A row exists. A tombstone of ANOTHER lifecycle is a genuinely new draft: revive it (revision continues, never repeats). A revival is a
      -- NEW live draft, so it counts against the 200 live-draft cap exactly as an insert does. (Only a draft write can hit this: a clinical
      -- Save only ever turns a row into a tombstone, which is exempt, so a Save never fails on the cap.)
      if exists (select 1 from public.client_note_drafts d
                 where d.practitioner_id = v_practitioner and d.client_id = p_client_id and d.kind = p_kind and d.target = p_target
                   and d.cleared_at is not null and not (p_generation = any(d.ended_generations)))
         and (select count(*) from public.client_note_drafts d where d.practitioner_id = v_practitioner and d.cleared_at is null) >= 200 then
        raise exception 'too many drafts for this practitioner' using errcode = 'check_violation';
      end if;
      update public.client_note_drafts d
         set fields = p_fields, revision = d.revision + 1, writer = p_writer, generation = p_generation,
             ended_generation = null, cleared_at = null
       where d.practitioner_id = v_practitioner and d.client_id = p_client_id and d.kind = p_kind and d.target = p_target
         and d.cleared_at is not null and not (p_generation = any(d.ended_generations))
      returning d.* into v_row;
      if found then
        return query select 'ok'::text, v_row.revision, v_row.fields, v_row.updated_at, v_row.generation;
        return;
      end if;
    else
      update public.client_note_drafts d
         set fields = p_fields, revision = d.revision + 1, writer = p_writer
       where d.practitioner_id = v_practitioner and d.client_id = p_client_id and d.kind = p_kind and d.target = p_target
         and d.cleared_at is null and d.generation = p_generation and d.revision = p_expected_revision
      returning d.* into v_row;
      if found then
        return query select 'ok'::text, v_row.revision, v_row.fields, v_row.updated_at, v_row.generation;
        return;
      end if;
    end if;

    select d.* into v_row from public.client_note_drafts d
    where d.practitioner_id = v_practitioner and d.client_id = p_client_id and d.kind = p_kind and d.target = p_target;
    if not found then
      -- Expected 0 and the row vanished between the statements (a sweep): try the insert again. Expected > 0: it is gone.
      if p_expected_revision > 0 or v_try >= 3 then
        return query select 'gone'::text, 0, '{}'::jsonb, null::timestamptz, null::uuid;
        return;
      end if;
    elsif v_row.cleared_at is not null then
      -- This lifecycle ended (ended_generation = p_generation), or a stale writer believed a draft was live. Terminal, no text.
      return query select 'cleared'::text, v_row.revision, '{}'::jsonb, null::timestamptz, null::uuid;
      return;
    elsif p_generation = any(v_row.ended_generations) then
      -- r4: this lifecycle ended earlier and the key has since been revived by another draft. G is over; the live draft is not G's to see or touch.
      return query select 'cleared'::text, v_row.revision, '{}'::jsonb, null::timestamptz, null::uuid;
      return;
    elsif v_row.generation = p_generation and v_row.writer is not null and v_row.writer = p_writer and v_row.fields = p_fields then
      -- A retry of a write that already applied (its response was lost): acknowledged success, not a conflict.
      return query select 'ok'::text, v_row.revision, v_row.fields, v_row.updated_at, v_row.generation;
      return;
    else
      return query select 'conflict'::text, v_row.revision, v_row.fields, v_row.updated_at, v_row.generation;
      return;
    end if;
  end loop;
end;
$$;

-- set_new_client_admission_mode: 0204_new_client_admission_mode.sql body, plus the 0554 suspension guard.
create or replace function public.set_new_client_admission_mode(
  p_studio_id uuid,
  p_mode text
)
returns table (outcome text, mode text, set_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_mode           text := lower(btrim(coalesce(p_mode, '')));
  v_practitioner   uuid;
  v_unstamped      boolean;
  v_now            timestamptz := now();
begin
  perform public.assert_studio_not_suspended(p_studio_id); -- 0554 (HON-83)
  if p_studio_id is null then
    return query select 'studio_not_found'::text, null::text, null::timestamptz;
    return;
  end if;

  -- The closed set, checked before anything is locked or written, so an
  -- unrecognised intent costs a studio nothing.
  if v_mode not in ('open', 'waitlist', 'closed') then
    return query select 'invalid_mode'::text, null::text, null::timestamptz;
    return;
  end if;

  -- MEMBERSHIP AND ROLE ARE RE-DERIVED HERE. is_studio_owner reads auth.uid()
  -- itself; nothing the caller passed can influence it.
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_authorized'::text, null::text, null::timestamptz;
    return;
  end if;

  -- AN UNSTAMPED STUDIO CANNOT BE SWITCHED TO OPEN OR CLOSED.
  --
  -- Why the rule is "unstamped" and not "email-only": the legacy email path
  -- commits through an external provider, so no check can make an owner
  -- transition and an in-flight join mutually exclusive, and this PR will not
  -- fake atomicity around a provider or build an outbox. The transition is
  -- removed instead - but it has to be removed by authority THE CALLER CANNOT
  -- CHOOSE.
  --
  -- A first version took the fact as a `p_legacy_email_only` argument computed
  -- by the settings action. That protected the UI and nothing else: this function
  -- is granted to `authenticated` and only verifies ownership, so an owner could
  -- call it straight through PostgREST, omit the argument or pass `false`, and
  -- restore the very race the block exists to remove.
  --
  -- `new_client_admission_mode_set_at IS NULL` is read HERE, from the row, under
  -- the lock this transaction already holds. Nothing the caller sends can change
  -- it, and the database needs no knowledge of the env lists to evaluate it.
  --
  -- WAITLIST IS ALWAYS ALLOWED, and it is the way out: it stamps the row, which
  -- both completes the cutover and makes the commit durable, after which normal
  -- OPEN / WAITLIST / CLOSED control is available. The accepted cost is that a
  -- studio which never used a waitlist must make that one stamping write before
  -- it can be CLOSED - a bounded, one-time step, and the price of an authority
  -- no caller can spoof.
  select s.new_client_admission_mode_set_at is null
    into v_unstamped
    from public.studios s
   where s.id = p_studio_id;

  if coalesce(v_unstamped, false) and v_mode in ('open', 'closed') then
    return query select 'legacy_waitlist_cutover_required'::text,
                        null::text, null::timestamptz;
    return;
  end if;

  -- The actor is resolved from the same session identity, never from a
  -- parameter, so the audit column records who the DATABASE believes acted.
  select p.id
    into v_practitioner
    from public.practitioners p
   where p.studio_id = p_studio_id
     and p.user_id = auth.uid()
     and p.active = true
     and p.role = 'owner'
   limit 1;

  -- ARM THE ROW-SCOPED PERMIT. Transaction-local (`is_local => true`), so it
  -- cannot leak to another statement, another session, or a later request, and
  -- it names THIS studio so a permit for A can never pass an update to B. This
  -- is the 0120 / 0203 idiom, unchanged.
  perform set_config('hone.admission_mode_studio_id', p_studio_id::text, true);

  -- No `updated_at` write: public.studios HAS NO SUCH COLUMN (it carries
  -- created_at and policy_updated_at only), and a plpgsql body is not
  -- name-resolved at create time, so an invented column here fails with 42703
  -- at CALL time - the command would never once succeed. The three admission
  -- fields are their own audit record; set_at IS the "when".
  update public.studios s
     set new_client_admission_mode        = v_mode,
         new_client_admission_mode_set_at = v_now,
         new_client_admission_mode_set_by = v_practitioner
   where s.id = p_studio_id;

  if not found then
    return query select 'studio_not_found'::text, null::text, null::timestamptz;
    return;
  end if;

  return query select 'ok'::text, v_mode, v_now;
end;
$$;

-- set_receptionist_legal_name_access: 0266_legal_name_receptionist_access.sql body, plus the 0554 suspension guard.
create or replace function public.set_receptionist_legal_name_access(p_studio_id uuid, p_enabled boolean)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_owner uuid;
  v_old   boolean;
begin
  perform public.assert_studio_not_suspended(p_studio_id); -- 0554 (HON-83)
  if p_studio_id is null or p_enabled is null or auth.uid() is null then
    raise exception 'set_receptionist_legal_name_access: studio, value and a signed-in caller are required' using errcode = '22004';
  end if;

  select p.id into v_owner
    from public.practitioners p
   where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner'
   limit 1;
  if v_owner is null then
    raise exception 'only an owner of the studio may change this setting' using errcode = '42501';
  end if;

  -- The default row is OFF and is not itself an audited change.
  insert into public.studio_legal_name_access (studio_id, receptionist_access, updated_by)
    values (p_studio_id, false, null)
    on conflict (studio_id) do nothing;

  select s.receptionist_access into v_old
    from public.studio_legal_name_access s
   where s.studio_id = p_studio_id
   for update;

  if v_old is not distinct from p_enabled then
    return false;
  end if;

  update public.studio_legal_name_access
     set receptionist_access = p_enabled, updated_at = now(), updated_by = v_owner
   where studio_id = p_studio_id;

  insert into public.client_legal_name_access_audit (studio_id, changed_by, changed_by_user, old_value, new_value)
    values (p_studio_id, v_owner, auth.uid(), v_old, p_enabled);

  return true;
end;
$$;

-- record_clinical_records_audit: 0233_clinical_records_audit_command.sql body, plus the 0554 suspension guard.
create or replace function public.record_clinical_records_audit(
  p_client_id uuid,
  p_action text,
  p_metadata jsonb,
  p_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_uid uuid := auth.uid();
  v_studio uuid;
  v_actor uuid;
  v_key text;
  v_value jsonb;
  v_text text;
  v_meta jsonb;
  v_id uuid;
begin
  perform public.assert_studio_not_suspended((select c.studio_id from public.clients c where c.id = p_client_id)); -- 0554 (HON-83)
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('clinical_records_previewed', 'clinical_records_printed') then
    raise exception 'unsupported clinical-records audit action' using errcode = '22023';
  end if;
  if p_metadata is null or jsonb_typeof(p_metadata) <> 'object' then
    raise exception 'metadata must be an object' using errcode = '22023';
  end if;
  -- Allow-listed keys only, string values only: the scope that was looked at
  -- and the preview a print was bound to. Never a name, a note or free text.
  for v_key, v_value in select key, value from jsonb_each(p_metadata) loop
    if v_key not in ('scope', 'day', 'from', 'to', 'session_id', 'preview_audit_id') then
      raise exception 'metadata key % is not allowed', v_key using errcode = '22023';
    end if;
    if jsonb_typeof(v_value) <> 'string' or length(v_value #>> '{}') > 64 then
      raise exception 'metadata value for % must be a short string', v_key using errcode = '22023';
    end if;
  end loop;
  if not (p_metadata ? 'scope') or (p_metadata ->> 'scope') not in ('session', 'day', 'range') then
    raise exception 'metadata.scope must be session, day or range' using errcode = '22023';
  end if;
  -- VALUE SHAPES (HIPAA review F2): dates are YYYY-MM-DD, ids are UUIDs.
  if exists (
    select 1 from jsonb_each_text(p_metadata) e
     where e.key in ('day', 'from', 'to') and e.value !~ '^\d{4}-\d{2}-\d{2}$'
  ) then
    raise exception 'metadata dates must be YYYY-MM-DD' using errcode = '22023';
  end if;
  -- ...and REAL calendar dates (HIPAA note N2): '2026-99-99' or '2026-02-30'
  -- has the shape but is not a date.
  for v_key, v_text in select key, value from jsonb_each_text(p_metadata) where key in ('day', 'from', 'to') loop
    begin
      perform v_text::date;
    exception when others then
      raise exception 'metadata % is not a calendar date', v_key using errcode = '22023';
    end;
  end loop;
  if exists (
    select 1 from jsonb_each_text(p_metadata) e
     where e.key in ('session_id', 'preview_audit_id')
       and e.value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'metadata ids must be UUIDs' using errcode = '22023';
  end if;
  -- THE KEY SET MATCHES THE SCOPE (F2): exactly the keys that scope uses.
  if (p_metadata ->> 'scope') = 'day'
     and (not (p_metadata ? 'day') or p_metadata ?| array['from', 'to', 'session_id']) then
    raise exception 'scope day requires day and nothing else' using errcode = '22023';
  end if;
  if (p_metadata ->> 'scope') = 'range'
     and (not (p_metadata ?& array['from', 'to']) or p_metadata ?| array['day', 'session_id']) then
    raise exception 'scope range requires from and to and nothing else' using errcode = '22023';
  end if;
  if (p_metadata ->> 'scope') = 'session'
     and (not (p_metadata ? 'session_id') or p_metadata ?| array['day', 'from', 'to']) then
    raise exception 'scope session requires session_id and nothing else' using errcode = '22023';
  end if;
  -- A RANGE IS ORDERED AND BOUNDED (Codex P2 4305625196): from <= to, and
  -- at most 366 days inclusive, the same limit the page enforces
  -- (lib/clinical-records/export-scope.ts MAX_RANGE_DAYS). The dates are
  -- already proven real calendar dates above, so the casts cannot fail.
  if (p_metadata ->> 'scope') = 'range' then
    if (p_metadata ->> 'from')::date > (p_metadata ->> 'to')::date then
      raise exception 'metadata range from must not be after to' using errcode = '22023';
    end if;
    if (p_metadata ->> 'to')::date - (p_metadata ->> 'from')::date + 1 > 366 then
      raise exception 'metadata range must span at most 366 days' using errcode = '22023';
    end if;
  end if;
  if p_action = 'clinical_records_previewed' and p_metadata ? 'preview_audit_id' then
    raise exception 'a preview does not reference a preview' using errcode = '22023';
  end if;
  if p_action = 'clinical_records_printed' and not (p_metadata ? 'preview_audit_id') then
    raise exception 'a print must reference the preview it printed' using errcode = '22023';
  end if;

  -- NORMALIZED SCOPE (Codex P1 4304947291). One canonical form is what is
  -- stored AND what a print is compared against: ids lowercased (the UUID
  -- check above accepts either case), dates already strict YYYY-MM-DD real
  -- dates, and jsonb equality ignores key order. So an equivalent scope
  -- matches and a different day, range or session never does.
  v_meta := p_metadata;
  if v_meta ? 'session_id' then
    v_meta := jsonb_set(v_meta, '{session_id}', to_jsonb(lower(v_meta ->> 'session_id')));
  end if;
  if v_meta ? 'preview_audit_id' then
    v_meta := jsonb_set(v_meta, '{preview_audit_id}', to_jsonb(lower(v_meta ->> 'preview_audit_id')));
  end if;

  -- The studio is the CLIENT's; the actor is the caller's own active OWNER
  -- row in that studio. Nothing about either is taken from the arguments.
  select c.studio_id into v_studio from public.clients c where c.id = p_client_id;
  if v_studio is null then
    raise exception 'client not found' using errcode = '42501';
  end if;
  select p.id into v_actor
    from public.practitioners p
   where p.studio_id = v_studio
     and p.user_id = v_uid
     and p.active = true
     and p.role = 'owner';
  if v_actor is null then
    raise exception 'only the studio owner can record a clinical-records export' using errcode = '42501';
  end if;
  -- A SESSION SCOPE NAMES THIS CLIENT'S SESSION (Codex P1 4305625192): the
  -- session must belong to p_client_id in the client's own studio, so an
  -- audit row can never pair one client with another client's session.
  -- It must also remain live, matching the export loader (Codex P2
  -- 4309703170). Check for BOTH preview and print, including deletion after
  -- an otherwise valid preview was issued.
  if (v_meta ->> 'scope') = 'session' and not exists (
    select 1 from public.sessions se
     where se.id = (v_meta ->> 'session_id')::uuid
       and se.client_id = p_client_id
       and se.studio_id = v_studio
       and se.deleted_at is null
  ) then
    raise exception 'the session is not this client''s session' using errcode = '22023';
  end if;
  -- A PRINT CITES A REAL PREVIEW (HIPAA review F3): an existing
  -- clinical_records_previewed row for the SAME client, actor and studio,
  -- of the SAME scope (its metadata equals the print's apart from
  -- preview_audit_id), and RECENT: created within the 30 minutes the print
  -- token itself allows (lib/clinical-records/print-token.ts
  -- PRINT_TOKEN_TTL_MS; HIPAA note N1).
  if p_action = 'clinical_records_printed' and not exists (
    select 1 from public.audit_logs a
     where a.id = (v_meta ->> 'preview_audit_id')::uuid
       and a.action = 'clinical_records_previewed'
       and a.entity_id = p_client_id
       and a.actor_id = v_actor
       and a.studio_id = v_studio
       and a.metadata = (v_meta - 'preview_audit_id')
       and a.created_at >= now() - interval '30 minutes'
       and a.created_at <= now()
  ) then
    raise exception 'the cited preview is not this owner''s preview of this client' using errcode = '22023';
  end if;

  insert into public.audit_logs (id, studio_id, actor_id, action, entity_type, entity_id, metadata)
  values (coalesce(p_id, gen_random_uuid()), v_studio, v_actor, p_action, 'client', p_client_id, v_meta)
  returning id into v_id;
  return v_id;
end;
$$;

-- audit_actor_is_caller: 0233_clinical_records_audit_command.sql body, plus the 0554 suspension guard.
create or replace function public.audit_actor_is_caller(target_actor_id uuid, target_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select target_actor_id is not null and exists (
    select 1
    from public.practitioners p
    where p.id = target_actor_id
      and p.studio_id = target_studio_id
      and p.user_id = auth.uid()
      and p.active = true
  )
    -- 0554 (HON-83): refuse a suspended studio.
    and not public.studio_is_suspended(target_studio_id);
$$;

-- client_id_photo_actor: 0375_client_identification_photo_store.sql body, plus the 0554 suspension guard.
create or replace function public.client_id_photo_actor(p_studio_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
    from public.practitioners p
   where p.user_id = auth.uid()
     and p.studio_id = p_studio_id
     and p.active = true
     and p.role in ('owner', 'practitioner')
    -- 0554 (HON-83): refuse a suspended studio.
    and not public.studio_is_suspended(p_studio_id);
$$;

-- member_owns_scoped_timed_block: 0253_member_scoped_block_authorship.sql body, plus the 0554 suspension guard.
create or replace function public.member_owns_scoped_timed_block(
  p_studio_id uuid,
  p_practitioner_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(
    p_studio_id is not null
    and p_practitioner_id is not null
    and public.studio_capacity_enabled(p_studio_id)
    and exists (
      select 1
        from public.practitioners p
       where p.id = p_practitioner_id
         and p.studio_id = p_studio_id
         and p.user_id = auth.uid()
         and p.active = true
    ),
    false
  )
    -- 0554 (HON-83): refuse a suspended studio.
    and not public.studio_is_suspended(p_studio_id);
$$;

-- treatment_image_actor: 0178_practitioner_identity_boundary.sql body, plus the 0554 suspension guard.
create or replace function public.treatment_image_actor(p_studio_id uuid)
returns table (studio_id uuid, practitioner_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select p.studio_id, p.id
    from public.practitioners p
   where p.user_id = auth.uid()
     and p.studio_id = p_studio_id
     and p.active = true
    -- 0554 (HON-83): refuse a suspended studio.
    and not public.studio_is_suspended(p_studio_id);
$$;

-- calendar_connection_outbound_ready: 0131_google_calendar_dual_destination.sql body, plus the 0554 suspension guard.
create or replace function public.calendar_connection_outbound_ready(
  p_connection_id uuid, p_studio_id uuid)
returns boolean language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select coalesce((
    select s.google_calendar_outbound_sync_enabled
       and c.connection_status = 'connected'
       and c.is_studio_calendar_owner
       and c.write_calendar_id is not null
       -- Destination-aware, fail-closed: a valid destination whose EXACT required
       -- scope is present. The NULL + cardinality guards defeat `@> '{}'`.
       and c.destination_mode is not null
       and public.calendar_required_event_scopes(c.destination_mode) is not null
       and cardinality(public.calendar_required_event_scopes(c.destination_mode)) >= 1
       and c.granted_scopes @> public.calendar_required_event_scopes(c.destination_mode)
       and sec.encrypted_refresh_token is not null
      from public.calendar_connections c
      join public.studios s on s.id = c.studio_id
      left join public.calendar_connection_secrets sec on sec.connection_id = c.id
     where c.id = p_connection_id and c.studio_id = p_studio_id
  ), false)
    -- 0554 (HON-83): refuse a suspended studio.
    and not public.studio_is_suspended(p_studio_id);
$$;


-- get_studio_machine_choices: 0435_machine_switches.sql body, plus the 0554 suspension guard.
create or replace function public.get_studio_machine_choices()
returns table (studio_id uuid, model_id text, enabled boolean, is_default boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select m.studio_id, m.model_id, m.enabled, (d.model_id = m.model_id) as is_default
    from public.studio_machine_models m
    join public.studio_machine_default d on d.studio_id = m.studio_id
   where exists (select 1 from public.practitioners pr where pr.studio_id = m.studio_id and pr.user_id = auth.uid() and pr.active and pr.role in ('owner', 'practitioner'))
     and public.platform_rollout_enabled_for('machine_switches', m.studio_id)
     and not public.studio_is_suspended(m.studio_id) -- 0554 (HON-83)
$$;

-- set_studio_machine_default: 0435_machine_switches.sql body, plus the 0554 suspension guard.
create or replace function public.set_studio_machine_default(p_studio uuid, p_model text)
returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_cur text;
begin
  if v_uid is null or p_studio is null or p_model is null
     or not exists (select 1 from public.practitioners pr
                     where pr.studio_id = p_studio and pr.user_id = v_uid and pr.active and pr.role = 'owner')
     or p_model not in ('dectro-apilus:xcell-pur', 'dectro-apilus:xcell-pro', 'dectro-apilus:senior-3g', 'dectro-apilus:junior-3g') then
    raise exception 'Not available.' using errcode = '42501';
  end if;
  perform public.assert_studio_not_suspended(p_studio); -- 0554 (HON-83)
  if not public.platform_rollout_enabled_for('machine_switches', p_studio) then
    raise exception 'Machine switches are not available yet.' using errcode = 'check_violation';
  end if;
  select d.model_id into v_cur from public.studio_machine_default d where d.studio_id = p_studio for update;
  if not found then raise exception 'Not available.' using errcode = '42501'; end if;
  perform 1 from public.studio_machine_models m where m.studio_id = p_studio and m.model_id = p_model and m.enabled for update;
  if not found then return 'not_enabled'; end if;
  if v_cur = p_model then return 'unchanged'; end if;
  update public.studio_machine_default set model_id = p_model, updated_by = v_uid, updated_at = now() where studio_id = p_studio;
  insert into public.studio_machine_setting_events (studio_id, kind, model_id, value, actor_user_id)
  values (p_studio, 'default_set', p_model, '{"default": true}'::jsonb, v_uid);
  return 'changed';
end $$;

-- set_studio_machine_model: 0435_machine_switches.sql body, plus the 0554 suspension guard.
create or replace function public.set_studio_machine_model(p_studio uuid, p_model text, p_enabled boolean)
returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_prev boolean;
  v_default text;
  v_version integer;
  v_label text;
begin
  if v_uid is null or p_studio is null or p_model is null or p_enabled is null
     or not exists (select 1 from public.practitioners pr
                     where pr.studio_id = p_studio and pr.user_id = v_uid and pr.active and pr.role = 'owner')
     or p_model not in ('dectro-apilus:xcell-pur', 'dectro-apilus:xcell-pro', 'dectro-apilus:senior-3g', 'dectro-apilus:junior-3g') then
    raise exception 'Not available.' using errcode = '42501';
  end if;
  perform public.assert_studio_not_suspended(p_studio); -- 0554 (HON-83)
  if not public.platform_rollout_enabled_for('machine_switches', p_studio) then
    raise exception 'Machine switches are not available yet.' using errcode = 'check_violation';
  end if;
  select d.model_id into v_default from public.studio_machine_default d where d.studio_id = p_studio for update;
  select m.enabled into v_prev from public.studio_machine_models m where m.studio_id = p_studio and m.model_id = p_model for update;
  if not found or v_default is null then raise exception 'Not available.' using errcode = '42501'; end if;
  if v_prev = p_enabled then
    -- AN EXPLICIT OWNER SET IS ALWAYS A RECORDED CHOICE, even when it changes nothing (a model seeded off that the owner switches off): the
    -- registration trigger reads the change log to know whether anyone decided, so a no-op set leaves its event when no choice is on record
    -- yet (and only then: an append-only table must not grow with every repeated click).
    if not exists (select 1 from public.studio_machine_setting_events e
                    where e.studio_id = p_studio and e.model_id = p_model and e.kind = 'model_set') then
      insert into public.studio_machine_setting_events (studio_id, kind, model_id, value, actor_user_id)
      values (p_studio, 'model_set', p_model, jsonb_build_object('enabled', p_enabled), v_uid);
    end if;
    return 'unchanged';
  end if;
  if not p_enabled and v_default = p_model then
    return 'is_default';
  end if;
  -- XCELL PRO SHARES THE xCELL FIELDS but nothing can chart it until its own contract is published, so it cannot be switched on before then
  -- (a studio must never be left with only a machine that charts nothing).
  if p_enabled and p_model = 'dectro-apilus:xcell-pro'
     and not exists (select 1 from public.machine_profile_mode_contract c where c.machine_profile_id = p_model) then
    return 'unpublished';
  end if;
  if p_enabled and p_model in ('dectro-apilus:senior-3g', 'dectro-apilus:junior-3g') then
    -- A NATIVE MODEL IS CHARTED ON A UNIT. Reuse a live registered unit; otherwise create one from the newest PUBLISHED contract, after the
    -- event (so the registration trigger reads a recorded choice and stays out). No published contract: nothing changes.
    perform pg_advisory_xact_lock(hashtextextended(p_studio::text || '|' || p_model, 0));
    if not exists (select 1 from public.studio_machines u
                    where u.studio_id = p_studio and u.machine_profile_id = p_model and u.retired_at is null and not u.is_unspecified) then
      select max(c.machine_profile_version) into v_version from public.machine_profile_mode_contract c where c.machine_profile_id = p_model;
      if v_version is null then
        return 'unpublished';
      end if;
      insert into public.studio_machine_setting_events (studio_id, kind, model_id, value, actor_user_id)
      values (p_studio, 'model_set', p_model, '{"enabled": true}'::jsonb, v_uid);
      v_label := case p_model when 'dectro-apilus:senior-3g' then 'Apilus Senior 3G' else 'Apilus Junior 3G' end;
      -- the display name is unique per studio (any unit, live or retired): a taken name gets the first free numbered suffix
      if exists (select 1 from public.studio_machines u where u.studio_id = p_studio and lower(btrim(u.display_name)) = lower(v_label)) then
        select v_label || ' (' || n || ')' into v_label
          from generate_series(2, 99) as n
         where not exists (select 1 from public.studio_machines u
                            where u.studio_id = p_studio and lower(btrim(u.display_name)) = lower(v_label || ' (' || n || ')'))
         order by n limit 1;
      end if;
      insert into public.studio_machines (studio_id, machine_profile_id, machine_profile_version, display_name, installed_options)
      values (p_studio, p_model, v_version, v_label, '{}');
      insert into public.studio_machine_setting_events (studio_id, kind, model_id, value, actor_user_id)
      values (p_studio, 'unit_created', p_model, '{"created": true}'::jsonb, v_uid);
      update public.studio_machine_models set enabled = true, updated_by = v_uid, updated_at = now()
       where studio_id = p_studio and model_id = p_model;
      return 'changed';
    end if;
  end if;
  update public.studio_machine_models set enabled = p_enabled, updated_by = v_uid, updated_at = now()
   where studio_id = p_studio and model_id = p_model;
  insert into public.studio_machine_setting_events (studio_id, kind, model_id, value, actor_user_id)
  values (p_studio, 'model_set', p_model, jsonb_build_object('enabled', p_enabled), v_uid);
  return 'changed';
end $$;

commit;
