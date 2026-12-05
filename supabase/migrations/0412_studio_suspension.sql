-- 0412 (HON-83): reversible studio suspension.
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
  action text not null check (action in ('suspended', 'restored')),
  reason text not null check (char_length(btrim(reason)) between 3 and 1000),
  actor_user_id uuid not null,
  actor_email text not null check (char_length(btrim(actor_email)) between 3 and 320),
  request_id uuid not null unique,
  created_at timestamptz not null default now()
);

create index if not exists studio_lifecycle_events_studio_idx
  on public.studio_lifecycle_events (studio_id, created_at desc);

comment on table public.studio_lifecycle_events is
  'HON-83/0412. Append-only record of studio suspend/restore: who, when, why. No FK to studios so it survives a later permanent deletion. Written only by set_studio_suspension; read by the admin studio page through service_role.';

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

  if p_action = 'suspend' and v_studio.suspended_at is not null then
    outcome := 'already_suspended';
    suspended_at := v_studio.suspended_at;
    return next;
    return;
  end if;
  if p_action = 'restore' and v_studio.suspended_at is null then
    outcome := 'already_active';
    return next;
    return;
  end if;

  perform set_config('hone.studio_suspension_studio_id', p_studio_id::text, true);
  update public.studios s
     set suspended_at = case p_action when 'suspend' then now() else null end
   where s.id = p_studio_id;
  perform set_config('hone.studio_suspension_studio_id', '', true);

  insert into public.studio_lifecycle_events
    (studio_id, studio_name, action, reason, actor_user_id, actor_email, request_id)
  values
    (p_studio_id, v_studio.name, case p_action when 'suspend' then 'suspended' else 'restored' end,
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
  'HON-83/0412. The only writer of studios.suspended_at and studio_lifecycle_events. Retry-safe by request id. service_role only: the admin action calls it after isAdmin.';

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

commit;
