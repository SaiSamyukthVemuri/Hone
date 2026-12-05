-- Reverts 0412 (HON-83 studio suspension). Restores the six replaced definitions byte-for-byte
-- (0001, 0167, 0178, 0216, 0363; create or replace keeps their grants), drops the triggers, the
-- two new functions, the event table and the state column. Deploy the pre-0412 app with it.
--
-- REFUSES while any studio is suspended: dropping the column would silently give a suspended
-- studio's staff, clients and public booking back their access. Restore every studio first.
-- Dropping studio_lifecycle_events discards the suspend/restore record; export it first if it
-- must be kept.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.studios where suspended_at is not null) then
    raise exception '0412 down: restore every suspended studio before rolling back';
  end if;
end;
$$;

drop trigger if exists appointments_refuse_suspended_studio on public.appointments;
drop trigger if exists new_client_waitlist_entries_refuse_suspended_studio on public.new_client_waitlist_entries;
drop trigger if exists new_client_waitlist_invitations_refuse_suspended_studio on public.new_client_waitlist_invitations;
drop function if exists public.refuse_new_rows_for_suspended_studio();

-- is_studio_member: as in 0001_init.sql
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
  );
$$;

-- is_studio_owner: as in 0001_init.sql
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
  );
$$;

-- session_actor_practitioner: as in 0167_session_write_commands.sql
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
     and p.active = true;

  if v_id is null then
    raise exception 'Inactive practitioners cannot edit sessions.'
      using errcode = 'check_violation';
  end if;

  return v_id;
end;
$$;

-- own_practitioner_in_studio: as in 0178_practitioner_identity_boundary.sql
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
     and p.active = true;
$$;

-- receptionist_actor_id: as in 0216_receptionist_membership_foundation.sql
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
   limit 1;
$$;

-- claim_waitlist_batch_items: as in 0363_waitlist_batch_and_replace.sql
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

drop function if exists public.my_suspended_studios();
drop function if exists public.set_studio_suspension(uuid, text, text, uuid, text, uuid);
drop trigger if exists studios_suspension_guard on public.studios;
drop function if exists public.studios_suspension_guard();
drop table if exists public.studio_lifecycle_events;
alter table public.studios drop column if exists suspended_at;

commit;
