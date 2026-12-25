-- KAPPA ONLY. Never add this file to a branch that goes to main, and never run it in production.
-- After 0411_catch_up.sql: a legacy area that carries the default machine's name (dectro-apilus:xcell, no unit) may be switched to MultiPlex too. One function, same signature and grants, no row changes.
begin;
set local lock_timeout = '5s';

do $check$
declare v_bad text;
begin
  select string_agg(w.fn, ', ') into v_bad
    from (values
      ('public.retire_multiplex_legacy_area(uuid,uuid,uuid,timestamptz,uuid[],text)', '12ee75d5722551f6b387afedf5b12a7b')) w(fn, body_md5)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(w.fn)
   where p.oid is null or pg_catalog.md5(p.prosrc) is distinct from w.body_md5;
  if v_bad is not null then
    raise exception '0411 labelled area: expected the caught-up 0411, not found for: %', v_bad using errcode = '23514';
  end if;
end;
$check$;

create or replace function public.retire_multiplex_legacy_area(
  p_session_id          uuid,
  p_client_id           uuid,
  p_block_id            uuid,
  p_expected_updated_at timestamptz,
  p_seen_pass_ids       uuid[],
  p_reason              text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id       uuid;
  v_practitioner_id uuid;
  v_block           record;
begin
  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);

  -- deleted_by is DERIVED from auth.uid(), never accepted from the caller (as in soft_delete_session_block).
  select p.id into v_practitioner_id
    from public.practitioners p
   where p.studio_id = v_studio_id
     and p.user_id = auth.uid()
     and p.active = true;

  if v_practitioner_id is null then
    raise exception 'Inactive practitioners cannot remove blocks.'
      using errcode = 'check_violation';
  end if;

  if p_reason is null or length(btrim(p_reason)) < 10 then
    raise exception 'Reason must be at least 10 characters.'
      using errcode = 'check_violation';
  end if;

  -- THE LOCK. Live or retired: a retry after this switch committed must find the row and answer from it.
  select b.id, b.updated_at, b.deleted_at, b.delete_reason, b.machine_profile_id, b.studio_machine_id
    into v_block
    from public.session_blocks b
   where b.id = p_block_id
     and b.session_id = p_session_id
     and b.studio_id = v_studio_id
     for update;

  if v_block.id is null then
    raise exception 'Block does not belong to this session.'
      using errcode = 'check_violation';
  end if;

  if v_block.deleted_at is not null then
    -- This switch's own retire already committed: nothing to do. Anything else retired it: the practitioner must reload.
    if v_block.delete_reason is not distinct from p_reason then
      return 'already_retired';
    end if;
    return 'changed';
  end if;

  -- MACHINE SETTINGS ON THE AREA (0223) are never hidden with it: refuse, nothing written. Before the version check, so the answer names the
  -- condition the practitioner can act on (a reload would show the same area and this same refusal).
  if exists (
    select 1
      from public.treatment_setup_captures c
     where c.session_block_id = p_block_id
  ) then
    return 'has_captures';
  end if;

  -- ONLY A LEGACY AREA is retired here, and only at the version the caller saw. 'dectro-apilus:xcell' without a unit is the default machine's name on
  -- a legacy area (0310), not a machine with its own readings.
  if (v_block.machine_profile_id is not null and v_block.machine_profile_id <> 'dectro-apilus:xcell')
     or v_block.studio_machine_id is not null
     or p_expected_updated_at is null
     or v_block.updated_at is distinct from p_expected_updated_at then
    return 'changed';
  end if;

  -- THE PASS LOCK. A pass is removed (softDeleteEntry) by a plain update of the entry alone, without the block lock, so the live passes are
  -- locked here before the set is compared: a remove that committed first is seen below, and one that comes later waits for this transaction
  -- and then finds the pass already voided.
  perform 1
     from public.electrolysis_entries e
    where e.block_id = p_block_id
      and e.session_id = p_session_id
      and e.deleted_at is null
      for update;

  -- The live passes must be EXACTLY the seen set. A live pass the caller did NOT see (another tab added it) is never voided: refuse, nothing
  -- written.
  if exists (
    select 1
      from public.electrolysis_entries e
     where e.block_id = p_block_id
       and e.session_id = p_session_id
       and e.deleted_at is null
       and not (e.id = any (coalesce(p_seen_pass_ids, '{}'::uuid[])))
  ) then
    return 'changed';
  end if;

  -- A seen pass that is no longer a live pass of this area (another tab removed it after the editor opened; removing a pass does not move the
  -- block's version) means the form carries data the chart no longer holds: refuse, nothing written.
  if exists (
    select 1
      from unnest(coalesce(p_seen_pass_ids, '{}'::uuid[])) as s(id)
     where s.id is null
        or not exists (
             select 1
               from public.electrolysis_entries e
              where e.id = s.id
                and e.block_id = p_block_id
                and e.session_id = p_session_id
                and e.deleted_at is null
           )
  ) then
    return 'changed';
  end if;

  -- Exactly the seen live passes, then the block alone. Photos are never touched (unlike the 0123 area-remove).
  update public.electrolysis_entries e
     set deleted_at = now(),
         deleted_by = v_practitioner_id,
         delete_reason = p_reason
   where e.block_id = p_block_id
     and e.session_id = p_session_id
     and e.deleted_at is null
     and e.id = any (coalesce(p_seen_pass_ids, '{}'::uuid[]));

  update public.session_blocks b
     set deleted_at = now(),
         deleted_by = v_practitioner_id,
         delete_reason = p_reason
   where b.id = p_block_id
     and b.deleted_at is null;

  return 'retired';
end;
$$;

comment on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], text) is
  'HON-8 (0411): atomic check-and-retire of a legacy area for the MultiPlex switch. Under the block row lock: refuses (''has_captures'', nothing written) when the block holds any machine-settings capture, and (''changed'', nothing written) when the version moved, the block holds a machine of its own (a unit, or a profile other than the legacy xCell name), or the live passes are not exactly the seen set (a pass added or removed elsewhere); otherwise voids exactly the seen passes and soft-retires the block in one transaction (''retired''). ''already_retired'' when this switch''s retire already committed.';

revoke execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], text) from public;
revoke execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], text) from anon;
revoke execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], text) from authenticated;
revoke execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], text) from service_role;

grant execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], text) to authenticated;

commit;
