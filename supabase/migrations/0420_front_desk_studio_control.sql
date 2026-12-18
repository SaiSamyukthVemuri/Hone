-- ORDER: apply this BEFORE the application change ships
-- ===========================================================================
-- 0420: FRONT DESK ON OR OFF FOR ONE STUDIO, WITH ITS SEAT LIMIT (Hone Admin -> Studios -> [Studio] -> Front Desk)
-- ===========================================================================
--
-- WHAT THIS IS. One platform-admin command, admin_set_studio_front_desk, that turns the Front Desk on or off for ONE studio and, when on, sets
-- that studio's receptionist seat limit. It REUSES the 0362 rollout commands (mode, add, remove) and the 0390/0405 seat commands (grant,
-- revoke); each of those still writes its own audit row, and this command adds one summary row per real change. The admin identity is passed
-- by the server after its own admin check and is EVIDENCE, not authority: the service_role-only grant is the boundary (as 0362 and 0390).
-- It also replaces ONE 0390 function, the receptionist-invitation guard, to fix the lock order (see LOCK ORDER and section 2).
--
-- ON (p_on true).
--   - The key 'front_desk' is in mode off or pilot (0390 refuses 'all'). A studio is on when the key is in pilot AND the studio is listed.
--   - Key OFF and ANY OTHER studio listed: refused with status 'other_studios_listed' and nothing written, because putting the key in pilot
--     would switch those studios on too. Turning one studio on never changes another.
--   - Key OFF and no other studio listed: set_platform_rollout_mode('front_desk', 'pilot'), then add_platform_rollout_studio.
--   - p_seat_limit given and different from the studio's current limit: every LIVE grant is revoked through admin_revoke_front_desk_seats (rows
--     kept) and ONE grant of p_seat_limit is made through admin_grant_front_desk_seats (source custom_agreed, no expiry). p_seat_limit null keeps
--     the grants exactly as they are. Lowering the limit deactivates nobody: a receptionist ranked beyond it is refused by the 0390 gate.
--   - Already on with the same limit: status 'unchanged', no grant, no audit row.
--
-- OFF (p_on false).
--   - remove_platform_rollout_studio (when listed), then this studio's PENDING RECEPTIONIST invitations become 'revoked'. Practitioner and owner
--     invitations, active receptionist rows and seat grants are KEPT: a signed-in receptionist is refused at their next call by the 0390 gate
--     (receptionist_actor_id and front_desk_access), and works again if Front Desk is turned back on.
--   - Already off and nothing pending: status 'unchanged', no audit row.
--
-- ANSWER. jsonb, always with status, seat_limit, seats_active, seats_reserved and invitations_revoked (0 where it does not apply). status is one
-- of: enabled, seat_limit_set, disabled, unchanged, not_found, other_studios_listed (which also carries other_studios). An unknown studio is
-- not_found with nothing written.
--
-- LOCK ORDER (the architecture review of the 0420 concurrency family, after two Codex P2s: a switch-off racing a new invitation, then a
-- switch-off holding the seat lock while waiting for an invitation row). Three paths, and the order each takes its locks:
--   1. SWITCH-OFF (this command, p_on false): the 'front_desk' platform_rollouts row FOR UPDATE -> the studio's platform_rollout_studios row
--      (deleted by remove_platform_rollout_studio) -> the rows of the receptionist invitations it cancels. It NEVER takes the seat lock.
--   2. INVITER (a receptionist invitation ENTERING 'pending'; the 0390 guard, replaced below): the same rollout row FOR SHARE -> the studio's
--      listing row FOR SHARE -> the per-studio seat lock hone:front-desk-seats:<studio> (front_desk_seat_claim).
--   3. ACCEPT (0141 reconcile + link_invited_membership): its invitation row FOR UPDATE -> the seat lock (front_desk_seat_claim, through the
--      studio_receptionists guard). It never locks the rollout or listing row.
--   ON (p_on true) takes the rollout row FOR UPDATE -> the seat lock -> the listing insert; 0362's mode, add and remove take the rollout row FOR
--   UPDATE first. The seat grants (0390, 0405) take the seat lock and then their own rows.
-- WHY THIS HAS NO CYCLE. The seat lock is still LAST on every path that takes it (0390's rule): no holder of the seat lock waits for a rollout,
-- listing or invitation row lock, because the only path that waits for invitation rows (the switch-off) no longer takes the seat lock at all.
-- The rollout and listing rows are taken in one order (rollout, then listing) by everyone who takes both. The accept locks neither, so a
-- switch-off waiting for an accept's invitation row is never waited for by that accept.
-- WHAT IT GUARANTEES. An invitation that passed the guard holds the rollout and listing rows (FOR SHARE) until it commits, so the switch-off
-- (rollout row FOR UPDATE, then the listing delete) waits for it and its single cancel then sees it. An invitation started after the switch-off
-- took the rollout row waits for the switch-off to commit, then finds the studio unlisted and is refused front_desk_not_enabled. So no receptionist invitation is left
-- pending by a switch-off. The same holds for the platform-wide pause (0362 set_platform_rollout_mode 'front_desk' -> 'off'): an in-flight
-- invitation delays the pause, and a later one waits and is refused. The pause itself has never cancelled invitations (an invitation already
-- pending stays pending and cannot be accepted while the key is off), and 0390 refuses mode 'all' for this key, so "on" is always "pilot AND
-- listed" and a studio that is on always has the listing row the guard locks.
--   An accept that commits before the switch-off reaches its row leaves an ACTIVE receptionist, whom the 0390 gate then refuses at the next call
--   (front_desk_access() returns no studio and the switch reads off: "Front Desk is off for this studio"), exactly like a receptionist who
--   accepted earlier.
-- The cancel is a revoke, so the guard (which claims only for a row entering 'pending') takes no lock for it.
--
-- REPLACES ONE 0390 FUNCTION. pending_invitations_front_desk_guard() gains the two FOR SHARE reads above, inside its entering-'pending' branch
-- and before the claim (an accept's pending -> accepted update never enters that branch). Everything else in it is unchanged. It refuses to
-- run unless the current body is exactly 0390's (md5), and the down restores 0390's body byte for byte.
--
-- STARTS AS IT IS. No row is written by this migration: every studio keeps its current state until an admin changes it.
begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0. Preconditions: the commands this one reuses, and the key
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.admin_grant_front_desk_seats(uuid,integer,text,text,timestamptz,uuid,text,uuid)') is null then
    raise exception '0420: the 0405 eight-argument admin_grant_front_desk_seats is missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.admin_revoke_front_desk_seats(uuid,text,uuid,text)') is null
     or to_regprocedure('public.admin_list_front_desk(uuid)') is null
     or to_regprocedure('public.front_desk_seat_limit(uuid)') is null then
    raise exception '0420: the 0390 Front Desk seat commands are missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.platform_rollout_check_actor(uuid,text)') is null
     or to_regprocedure('public.set_platform_rollout_mode(text,text,uuid,text)') is null
     or to_regprocedure('public.add_platform_rollout_studio(text,uuid,uuid,text)') is null
     or to_regprocedure('public.remove_platform_rollout_studio(text,uuid,uuid,text)') is null
     or to_regprocedure('public.platform_rollout_enabled_for(text,uuid)') is null then
    raise exception '0420: the 0362 rollout commands are missing' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.platform_rollouts where key = 'front_desk') then
    raise exception '0420: the front_desk rollout key is missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.admin_set_studio_front_desk(uuid,boolean,integer,uuid,text)') is not null then
    raise exception '0420: admin_set_studio_front_desk already exists' using errcode = 'check_violation';
  end if;
  -- Section 2 replaces exactly the 0390 receptionist-invitation guard, and the down restores that body byte for byte: refuse anything else.
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.pending_invitations_front_desk_guard()'))
     is distinct from 'aeb1bd787b424712cbde73f83c87cff4' then
    raise exception '0420: pending_invitations_front_desk_guard is not the 0390 body' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from pg_trigger t
                  where t.tgname = 'pending_invitations_front_desk_guard_trg' and t.tgrelid = 'public.pending_invitations'::regclass
                    and t.tgfoid = to_regprocedure('public.pending_invitations_front_desk_guard()') and not t.tgisinternal) then
    raise exception '0420: the 0390 pending_invitations_front_desk_guard_trg trigger is missing' using errcode = 'check_violation';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. The command
-- ---------------------------------------------------------------------------
create function public.admin_set_studio_front_desk(
  p_studio_id     uuid,
  p_on            boolean,
  p_seat_limit    integer,
  p_actor_user_id uuid,
  p_actor_email   text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_mode         text;
  v_listed       boolean;
  v_was_on       boolean;
  v_others       integer;
  v_limit_before integer;
  v_limit_after  integer;
  v_active       integer;
  v_reserved     integer;
  v_revoked      integer := 0;
  v_changed      boolean := false;
  v_grant        record;
  v_out          text;
begin
  perform public.platform_rollout_check_actor(p_actor_user_id, p_actor_email);
  if p_on is null then
    raise exception 'front desk: choose on or off' using errcode = '23514';
  end if;
  if p_seat_limit is not null and p_seat_limit not between 1 and 50 then
    raise exception 'front desk: the seat limit must be between 1 and 50' using errcode = '23514';
  end if;

  -- LOCK ORDER: the rollout row first, always.
  select r.mode into v_mode from public.platform_rollouts r where r.key = 'front_desk' for update;
  if not found then
    raise exception 'front desk: the front_desk rollout key is missing' using errcode = '23514';
  end if;

  if p_studio_id is null or not exists (select 1 from public.studios s where s.id = p_studio_id) then
    return jsonb_build_object('status', 'not_found', 'seat_limit', 0, 'seats_active', 0, 'seats_reserved', 0, 'invitations_revoked', 0);
  end if;

  v_listed := exists (select 1 from public.platform_rollout_studios s where s.rollout_key = 'front_desk' and s.studio_id = p_studio_id);
  v_was_on := v_mode = 'pilot' and v_listed;

  if p_on then
    -- Turning the key on would switch on every studio already listed: refuse before writing anything.
    if v_mode = 'off' then
      select count(*) into v_others
        from public.platform_rollout_studios s
       where s.rollout_key = 'front_desk' and s.studio_id <> p_studio_id;
      if v_others > 0 then
        return jsonb_build_object('status', 'other_studios_listed', 'other_studios', v_others,
                                  'seat_limit', public.front_desk_seat_limit(p_studio_id),
                                  'seats_active', (select count(*) from public.studio_receptionists sr where sr.studio_id = p_studio_id and sr.active),
                                  'seats_reserved', (select count(*) from public.pending_invitations pi
                                                      where pi.studio_id = p_studio_id and pi.role = 'receptionist' and pi.status = 'pending'),
                                  'invitations_revoked', 0);
      end if;
    end if;

    -- LOCK ORDER: the seat lock after the rollout row; the current limit is read only under it.
    perform pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || p_studio_id::text, 0));
    v_limit_before := public.front_desk_seat_limit(p_studio_id);

    if v_mode = 'off' then
      perform public.set_platform_rollout_mode('front_desk', 'pilot', p_actor_user_id, p_actor_email);
      v_changed := true;
    end if;
    if not v_listed then
      v_out := public.add_platform_rollout_studio('front_desk', p_studio_id, p_actor_user_id, p_actor_email);
      if v_out <> 'added' then
        raise exception 'front desk: the studio could not be listed (%)', v_out using errcode = '55000';
      end if;
      v_changed := true;
    end if;

    if p_seat_limit is not null and p_seat_limit <> v_limit_before then
      for v_grant in
        select g.id from public.studio_front_desk_seats g
         where g.studio_id = p_studio_id and g.revoked_at is null and (g.expires_at is null or g.expires_at > now())
         order by g.granted_at, g.id
      loop
        perform public.admin_revoke_front_desk_seats(v_grant.id, 'Replaced by the studio''s Front Desk seat limit', p_actor_user_id, p_actor_email);
      end loop;
      perform public.admin_grant_front_desk_seats(p_studio_id, p_seat_limit, 'custom_agreed', 'Seat limit set from the studio''s Front Desk control',
                                                  null, p_actor_user_id, p_actor_email, null);
      v_changed := true;
    end if;

    v_limit_after := public.front_desk_seat_limit(p_studio_id);
    select count(*) into v_active from public.studio_receptionists sr where sr.studio_id = p_studio_id and sr.active;
    select count(*) into v_reserved from public.pending_invitations pi
     where pi.studio_id = p_studio_id and pi.role = 'receptionist' and pi.status = 'pending';

    if not v_changed then
      return jsonb_build_object('status', 'unchanged', 'seat_limit', v_limit_after, 'seats_active', v_active, 'seats_reserved', v_reserved,
                                'invitations_revoked', 0);
    end if;
    insert into public.admin_action_events (actor_user_id, actor_email, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata)
    values (p_actor_user_id, p_actor_email, 'admin', p_studio_id, 'front_desk', p_studio_id::text,
            case when v_was_on then 'front_desk_studio_seat_limit_set' else 'front_desk_studio_enabled' end, 'succeeded', 'admin',
            jsonb_build_object('seat_limit_before', v_limit_before, 'seat_limit_after', v_limit_after, 'mode_before', v_mode,
                               'seats_active', v_active, 'seats_reserved', v_reserved));
    return jsonb_build_object('status', case when v_was_on then 'seat_limit_set' else 'enabled' end,
                              'seat_limit', v_limit_after, 'seats_active', v_active, 'seats_reserved', v_reserved, 'invitations_revoked', 0);
  end if;

  -- OFF. LOCK ORDER (see the header): the rollout row (taken above), the listing row, then the rows of the invitations it cancels; never the seat
  -- lock. An invitation that passed the guard holds the rollout and listing rows FOR SHARE until it commits, so this transaction waited for it
  -- above and the one cancel below sees it; a later invitation waits for this transaction and is then refused.
  if v_listed then
    perform public.remove_platform_rollout_studio('front_desk', p_studio_id, p_actor_user_id, p_actor_email);
  end if;
  update public.pending_invitations pi
     set status = 'revoked'
   where pi.studio_id = p_studio_id and pi.role = 'receptionist' and pi.status = 'pending';
  get diagnostics v_revoked = row_count;

  v_limit_after := public.front_desk_seat_limit(p_studio_id);
  select count(*) into v_active from public.studio_receptionists sr where sr.studio_id = p_studio_id and sr.active;
  select count(*) into v_reserved from public.pending_invitations pi
   where pi.studio_id = p_studio_id and pi.role = 'receptionist' and pi.status = 'pending';

  if not v_listed and v_revoked = 0 then
    return jsonb_build_object('status', 'unchanged', 'seat_limit', v_limit_after, 'seats_active', v_active, 'seats_reserved', v_reserved,
                              'invitations_revoked', 0);
  end if;
  insert into public.admin_action_events (actor_user_id, actor_email, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata)
  values (p_actor_user_id, p_actor_email, 'admin', p_studio_id, 'front_desk', p_studio_id::text, 'front_desk_studio_disabled', 'succeeded', 'admin',
          jsonb_build_object('receptionists_active', v_active, 'invitations_revoked', v_revoked, 'seat_limit', v_limit_after));
  return jsonb_build_object('status', 'disabled', 'seat_limit', v_limit_after, 'seats_active', v_active, 'seats_reserved', v_reserved,
                            'invitations_revoked', v_revoked);
end;
$$;

-- Grants: ALL FOUR default-granted roles revoked by name, then service_role only (the admin server path).
revoke all privileges on function public.admin_set_studio_front_desk(uuid, boolean, integer, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.admin_set_studio_front_desk(uuid, boolean, integer, uuid, text) to service_role;

comment on function public.admin_set_studio_front_desk(uuid, boolean, integer, uuid, text) is
  '0420. Platform admin: turn Front Desk on or off for one studio and set its receptionist seat limit. Service role only; audits every real change.';

-- ---------------------------------------------------------------------------
-- 2. The 0390 receptionist-invitation guard, with the 0420 lock order
-- ---------------------------------------------------------------------------
-- 0390's body with ONE change: the two FOR SHARE reads, inside the entering-'pending' branch and before the claim takes the seat lock (see
-- LOCK ORDER). A studio that is not listed has no listing row to lock, and the claim then refuses it. The trigger (0390) is unchanged and keeps
-- pointing at this function.
create or replace function public.pending_invitations_front_desk_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_claim text;
begin
  if new.role = 'receptionist' and new.status = 'pending'
     and (tg_op = 'INSERT'
          or old.role is distinct from 'receptionist'
          or old.status is distinct from 'pending'
          or old.studio_id is distinct from new.studio_id) then
    -- 0420 LOCK ORDER: the front_desk rollout row, then this studio's listing row, both FOR SHARE until commit, then (in the claim) the seat
    -- lock, last. A switch-off or a pause waits for this invitation; an invitation started after either waits for it and is then refused.
    perform 1 from public.platform_rollouts r where r.key = 'front_desk' for share;
    perform 1 from public.platform_rollout_studios s where s.rollout_key = 'front_desk' and s.studio_id = new.studio_id for share;
    v_claim := public.front_desk_seat_claim(new.studio_id, null, new.id);
    if v_claim = 'front_desk_off' then
      raise exception 'front_desk_not_enabled' using errcode = 'P0001';
    elsif v_claim = 'seat_limit' then
      raise exception 'front_desk_seat_limit_reached' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
-- A trigger function: no role calls it directly. ALL FOUR roles revoked by name, as 0390 did.
revoke all privileges on function public.pending_invitations_front_desk_guard() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Self-check: the end state is exactly what is claimed
-- ---------------------------------------------------------------------------
do $$
declare
  g constant text := 'public.pending_invitations_front_desk_guard()';
begin
  if has_function_privilege('anon', g, 'execute') or has_function_privilege('authenticated', g, 'execute')
     or has_function_privilege('service_role', g, 'execute')
     or exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = g::regprocedure and a.grantee = 0) then
    raise exception '0420 self-check: a role other than the owner can execute pending_invitations_front_desk_guard' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = g::regprocedure) = 'aeb1bd787b424712cbde73f83c87cff4'
     or (select position('for share' in p.prosrc) from pg_proc p where p.oid = g::regprocedure) = 0 then
    raise exception '0420 self-check: pending_invitations_front_desk_guard was not replaced' using errcode = 'check_violation';
  end if;
end;
$$;
do $$
declare
  f constant text := 'public.admin_set_studio_front_desk(uuid,boolean,integer,uuid,text)';
begin
  if has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute') then
    raise exception '0420 self-check: anon or authenticated can execute admin_set_studio_front_desk' using errcode = 'check_violation';
  end if;
  if not has_function_privilege('service_role', f, 'execute') then
    raise exception '0420 self-check: service_role cannot execute admin_set_studio_front_desk' using errcode = 'check_violation';
  end if;
  if exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = f::regprocedure and a.grantee = 0) then
    raise exception '0420 self-check: public can execute admin_set_studio_front_desk' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
