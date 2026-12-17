-- ORDER: apply this BEFORE the application change ships
-- 0527. Removing a practitioner never silently orphans their future appointments (PD-P22-01).
-- set_practitioner_active_locked (0150) deactivated a practitioner who still had future confirmed
-- appointments: they stayed on someone who can no longer sign in or be booked. Deactivation is now
-- refused with 'has_future_appointments' until each one is reassigned or cancelled. The check runs
-- after lock_studio_and_assert_owner takes the studio row lock, the lock every booking and move
-- command takes first, so a booking cannot slip in between the check and the update. Reactivation
-- and history (past, completed, cancelled appointments) are unchanged. Signature, return type and
-- grants are exactly 0150's.
-- Restore (Sam, 17 Dec): revert_appointment_outcome gains a six-argument form taking an active
-- replacement. A future appointment whose practitioner is inactive is refused with
-- 'practitioner_inactive' unless a replacement is named; history is restored unchanged. The
-- five-argument form keeps its signature and grants and passes no replacement.
begin;
set local lock_timeout = '5s';

create or replace function public.set_practitioner_active_locked(
  p_studio_id              uuid,
  p_actor_practitioner_id  uuid,
  p_target_practitioner_id uuid,
  p_active                 boolean
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_gate       text;
  v_target_role text;
begin
  v_gate := public.lock_studio_and_assert_owner(p_studio_id, p_actor_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;

  select pr.role into v_target_role
    from public.practitioners pr
   where pr.id = p_target_practitioner_id and pr.studio_id = p_studio_id
   for update;
  if v_target_role is null then
    return 'invalid_practitioner';
  end if;
  if v_target_role = 'owner' then
    return 'cannot_modify_owner';
  end if;
  if p_target_practitioner_id = p_actor_practitioner_id then
    return 'cannot_modify_owner';
  end if;

  if not coalesce(p_active, false) and exists (
    select 1 from public.appointments a
     where a.studio_id = p_studio_id
       and a.practitioner_id = p_target_practitioner_id
       and a.status = 'confirmed'
       and a.starts_at > now()
  ) then
    return 'has_future_appointments';
  end if;

  update public.practitioners
     set active = coalesce(p_active, false)
   where id = p_target_practitioner_id and studio_id = p_studio_id;
  return 'ok';
end;
$$;

revoke execute on function public.set_practitioner_active_locked(uuid, uuid, uuid, boolean) from public;
revoke execute on function public.set_practitioner_active_locked(uuid, uuid, uuid, boolean) from anon;
revoke execute on function public.set_practitioner_active_locked(uuid, uuid, uuid, boolean) from authenticated;
grant execute on function public.set_practitioner_active_locked(uuid, uuid, uuid, boolean) to service_role;

CREATE OR REPLACE FUNCTION public.revert_appointment_outcome(p_appointment_id uuid, p_studio_id uuid, p_actor_user_id uuid, p_expected_status text, p_reason text, p_replacement_practitioner_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
declare
  -- Minimum meaningful reason, AFTER btrim. SQL owns normalisation; the client
  -- cannot satisfy this with whitespace.
  c_min_reason  constant integer  := 10;
  c_window      constant interval := interval '72 hours';

  v_practitioner_id uuid;
  v_role            text;
  v_reason          text;
  v_appt            public.appointments;
  v_blocking        text;
  v_baseline_action text;
  v_baseline_id     uuid;
  v_baseline_at     timestamptz;
  v_updated         integer;
  v_assignee_active boolean;
  v_new_practitioner uuid;
  v_cap             boolean;
  v_avail           text;
begin
  -- GATE 1 — actor. Membership and role are derived here, never accepted from
  -- the caller. A non-member is refused before any appointment is looked at,
  -- so this command cannot be used to probe another studio's schedule.
  select r.practitioner_id, r.actor_role
    into v_practitioner_id, v_role
    from public.appointment_actor_role(p_studio_id, p_actor_user_id) r;
  if v_practitioner_id is null then
    return 'not_a_member';
  end if;
  if v_role <> 'owner' then
    return 'not_owner';
  end if;

  -- GATE 2 — the requested target must be a terminal status this command
  -- understands. Checked before any row is touched.
  if p_expected_status is null
     or p_expected_status not in ('completed', 'no_show', 'cancelled') then
    return 'not_terminal';
  end if;

  -- GATE 3 — reason. SQL owns the whitespace normalisation.
  v_reason := btrim(coalesce(p_reason, ''));
  if length(v_reason) < c_min_reason then
    return 'reason_too_short';
  end if;

  -- GATE 4 — lock. Cross-studio and unknown are indistinguishable.
  v_appt := public.lock_appointment_for_command(p_appointment_id, p_studio_id);
  if v_appt.id is null then
    return 'appointment_not_found';
  end if;

  -- GATE 5 — optimistic concurrency. The caller states the status it saw; if
  -- the row has moved since, refuse rather than overwrite. A second identical
  -- invocation lands here (the row is now 'confirmed') and is refused
  -- truthfully with `status_mismatch` rather than silently "succeeding".
  if v_appt.status <> p_expected_status then
    return 'status_mismatch';
  end if;

  -- GATE 6 — blocking dependents, checked independently of everything above.
  v_blocking := public.appointment_has_blocking_dependents(p_appointment_id, p_studio_id);
  if v_blocking is not null then
    return 'blocked_' || v_blocking;
  end if;

  -- GATE 7 — the audit baseline that established the CURRENT outcome, and the
  -- repair window measured from it. Absence REFUSES; it never permits.
  v_baseline_action := case v_appt.status
                         when 'completed' then 'marked_complete'
                         when 'no_show'   then 'marked_no_show'
                         when 'cancelled' then 'cancelled'
                       end;

  select aa.id, aa.created_at
    into v_baseline_id, v_baseline_at
    from public.appointment_audit aa
   where aa.appointment_id = p_appointment_id
     and aa.action = v_baseline_action
   order by aa.created_at desc, aa.id desc
   limit 1;

  if v_baseline_id is null then
    return 'no_audit_baseline';
  end if;

  -- Inclusive at exactly 72 hours: a repair AT the boundary is allowed.
  if now() - v_baseline_at > c_window then
    return 'repair_window_expired';
  end if;

  -- GATE 8 (0527, Sam 17 Dec) — a FUTURE appointment is never restored onto a
  -- practitioner who is no longer active; the owner names an active replacement
  -- in the same call. Past appointments keep their attribution. A replacement
  -- is refused when none is needed, so restore is never a back-door reassign.
  -- Serialised with set_practitioner_active_locked by the studio row lock that
  -- lock_appointment_for_command took in GATE 4.
  select pr.active into v_assignee_active
    from public.practitioners pr
   where pr.id = v_appt.practitioner_id and pr.studio_id = p_studio_id;
  if v_appt.starts_at > now() and v_assignee_active is distinct from true then
    if p_replacement_practitioner_id is null then
      return 'practitioner_inactive';
    end if;
    perform 1 from public.practitioners pr
     where pr.id = p_replacement_practitioner_id and pr.studio_id = p_studio_id and pr.active = true;
    if not found then
      return 'invalid_replacement';
    end if;
    -- The replacement passes the checks move_appointment_core applies to a
    -- reassign (Codex P2 on #2365): service eligibility in a capacity studio,
    -- then working hours and closures at the appointment's own time.
    select coalesce(s.practitioner_capacity_enabled, false) into v_cap
      from public.studios s where s.id = p_studio_id;
    if v_cap and v_appt.service_id is not null and not exists (
      select 1 from public.service_practitioners sp
       where sp.service_id = v_appt.service_id and sp.practitioner_id = p_replacement_practitioner_id
    ) then
      return 'not_eligible';
    end if;
    v_avail := public.validate_appointment_availability(
      p_studio_id, p_replacement_practitioner_id, v_appt.service_id,
      v_appt.starts_at, v_appt.ends_at, v_appt.id, false
    );
    if v_avail <> 'ok' then
      return v_avail;
    end if;
    v_new_practitioner := p_replacement_practitioner_id;
  elsif p_replacement_practitioner_id is not null then
    return 'replacement_not_needed';
  else
    v_new_practitioner := v_appt.practitioner_id;
  end if;

  -- MUTATION. The expected status is repeated in the predicate so the
  -- concurrency check is enforced by the UPDATE itself, not merely by GATE 5.
  -- Re-arming the 0029 exclusion (and the 0030 shadow) can raise 23P01.
  begin
    update public.appointments a
       set status              = 'confirmed',
           practitioner_id     = v_new_practitioner,
           cancellation_reason = null,
           cancelled_at        = null,
           cancelled_by        = null,
           -- 0220: a reverted appointment has no canceller. Both attribution
           -- columns are cleared with the role word (Codex P2 4244674652 on
           -- #862; 0174 GROUP 3.4 already states this rule for its backfill).
           cancelled_by_practitioner_id = null,
           cancelled_by_receptionist_id = null,
           updated_at          = now()
     where a.id = p_appointment_id
       and a.studio_id = p_studio_id
       and a.status = p_expected_status;
    get diagnostics v_updated = row_count;
  exception
    when exclusion_violation then       -- 23P01
      return 'slot_conflict';
  end;

  if v_updated <> 1 then
    -- Unreachable under the row lock held since GATE 4; treated as a refusal
    -- rather than an assertion so the command cannot report success on zero
    -- rows (the "zero-row write looks like success" trap, 0172 test §1).
    return 'status_mismatch';
  end if;

  -- EXACTLY ONE audit event, only on success.
  perform public.write_appointment_audit(
    p_appointment_id,
    'practitioner',
    v_practitioner_id,
    'outcome_reverted',
    jsonb_build_object(
      'source',            'appointment_repair_command',
      'previous_status',   p_expected_status,
      'new_status',        'confirmed',
      'reason',            v_reason,
      'baseline_audit_id', v_baseline_id,
      'baseline_at',       v_baseline_at
    ) || case when v_new_practitioner is distinct from v_appt.practitioner_id
              then jsonb_build_object('previous_practitioner_id', v_appt.practitioner_id,
                                      'new_practitioner_id', v_new_practitioner)
              else '{}'::jsonb end
  );

  return 'ok';
end;
$function$;

CREATE OR REPLACE FUNCTION public.revert_appointment_outcome(p_appointment_id uuid, p_studio_id uuid, p_actor_user_id uuid, p_expected_status text, p_reason text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
begin
  return public.revert_appointment_outcome(p_appointment_id, p_studio_id, p_actor_user_id, p_expected_status, p_reason, null::uuid);
end;
$function$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'public.revert_appointment_outcome(uuid, uuid, uuid, text, text)',
    'public.revert_appointment_outcome(uuid, uuid, uuid, text, text, uuid)'
  ] loop
    execute format('revoke execute on function %s from public', fn);
    execute format('revoke execute on function %s from anon', fn);
    execute format('revoke execute on function %s from authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;

commit;
