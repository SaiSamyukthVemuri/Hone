-- 0411 (HON-8, #1935; NOT applied to production; applied out of order, after 0454): retire a legacy treatment area for the MultiPlex switch in ONE transaction.
-- ORDER: apply this BEFORE the application change ships
--
-- THE GAP. The switch's retire (convert-multiplex-actions.ts `retireLegacyArea`) read the earlier area's version and its live pass ids, refused
-- when anything unseen existed, voided the seen passes one by one, read again, then called soft_delete_session_block (0166). Every step was its
-- own round-trip, so another tab's write could land between the LAST read and the void or the retire: an added pass (add_electrolysis_pass
-- writes only the entries, so the block's version does not move), an area edit, a re-finish. The retire then voided or hid work the
-- practitioner never saw.
--
-- THE FIX. One command does the check AND the retire under the block's row lock:
--   * the caller sends the version it saw (`p_expected_updated_at`) and the EXACT set of live pass ids it saw (`p_seen_pass_ids`);
--   * the block row is locked FOR UPDATE (live or retired), then, under that lock:
--       - ANY machine-settings capture on the block -> 'has_captures', NOTHING written (see CAPTURES);
--       - a moved version, a block that holds a machine of its own (see THE LABELLED AREA), or a live pass set that is not EXACTLY the seen set -> 'changed',
--         NOTHING written. Both directions: a live pass outside the seen set (another tab ADDED it), and a seen pass that is no longer a live pass
--         of this area (another tab REMOVED it: softDeleteEntry writes only the entry, so the block's version does not move, and the form
--         still carries the removed pass's hairs, notes and observations into the replacement);
--       - otherwise exactly the seen live passes are voided and the block is soft-retired, both with `p_reason`, in this transaction -> 'retired';
--   * a block this switch already retired (delete_reason = p_reason) -> 'already_retired', nothing written (a retry after a lost answer);
--     a block retired by anything else -> 'changed' (another tab removed it; the practitioner reloads).
-- Refusal is a RETURN value, not an exception: every check runs before any write, so 'changed' and 'has_captures' prove nothing was written, and
-- the app can tell them apart from a failure (which rolls the whole transaction back and is retried).
--
-- CAPTURES (0223): REFUSED, NEVER SHOWN. A legacy area never shows its machine-settings captures (the app mounts the recorded-setups panel only on
-- native areas), so the practitioner switching it could not have seen one, and hiding the area would hide them. So an area holding ANY capture is
-- never retired here: 'has_captures', nothing written, whether the capture was there when the page loaded or another tab recorded it just before
-- this command. That one check needs no seen-capture set from the caller. The direct capture commands, record_treatment_setup_group and
-- record_treatment_setup_submission, write to a block WITHOUT moving its version (FOR SHARE on the session and then the block, assert_setup_scope),
-- so the version check alone cannot see one. Captures are the whole unit: a capture is immutable and never voided (no deleted_at, 0223 refuses an
-- update), and every reading carries a NOT NULL composite foreign key to its capture, so "no capture on this block" covers every reading. A
-- submission row holds no readings of its own: it only groups the captures it produced. Nothing here writes a capture. The check runs before the
-- version check, so an area holding a capture is told so at once rather than told to reload into the same refusal.
--
-- THE LABELLED AREA. A legacy area may carry the default machine's name: machine_profile_id = 'dectro-apilus:xcell' with no unit (0310). That is a
-- label on an area whose readings are legacy passes, so it is retired like an unnamed one. Any other profile, or any unit, is a machine with its
-- own readings and is refused ('changed').
--
-- WHY THE GAP CANNOT REOPEN. Every writer that can add or change work on a live block takes a lock on the block row that conflicts with this
-- command's FOR UPDATE, and requires the block live after taking it: add_electrolysis_pass and update_block_with_entry go through
-- assert_block_in_session (0166: FOR UPDATE, deleted_at is null); the machine identity / capture wrapper locks the block (0310) and moves updated_at;
-- the 0223 capture commands take FOR SHARE on the block and then re-read it requiring deleted_at is null in a later statement. So a concurrent
-- writer either commits BEFORE this command takes the lock (its capture exists: refused; its pass is outside the seen set, or the version moved:
-- refused) or waits
-- for it and then finds the block retired (its own command refuses). Removing a pass takes no block lock, so the live passes are locked too
-- (FOR UPDATE, after the block): a remove that committed first leaves a seen pass no longer live (refused), and a later one waits and then
-- updates nothing (the pass is already voided). READ COMMITTED: each statement below takes a fresh snapshot after the lock is
-- held, so a writer that committed while this command waited is seen.
-- SINCE 0435: every write to electrolysis_entries also takes FOR SHARE on its block (trigger electrolysis_entries_share_lock_block), after the
-- entry row is locked. A pass remove racing this command can therefore deadlock with it (entry then block, against block then entry). Postgres
-- aborts one of the two with 40P01 and that transaction writes nothing: either the remove fails and is retried, or this command fails, the app
-- reports the switch as unfinished, and the next Save retries it. Applied out of order after 0435, this function's behaviour is otherwise unchanged.
--
-- TENANT AND ROLE: exactly soft_delete_session_block's. assert_session_writable (0166) resolves the studio from the session and requires the
-- caller to be an ACTIVE practitioner of it (auth.uid()); p_client_id can refuse, never redirect; deleted_by is derived from auth.uid(). Any
-- active practitioner, like the block and pass removals it replaces. The block must belong to that session and studio.
--
-- LOCK ORDER: block, then its entries. The same order as add_electrolysis_pass and update_block_with_entry (block lock, then the entry), so they
-- cannot deadlock against this. It takes no session lock (assert_session_writable is a plain read) and no capture lock (captures are only read),
-- so it cannot form a cycle with the captures' session-then-block FOR SHARE (0223): it waits for a capture holding the block, or a capture waits
-- for it, never both.
--
-- PRIVILEGES: EXECUTE revoked from public, anon, authenticated and service_role by name, then granted to authenticated only (the app calls it
-- with the practitioner's own session; auth.uid() is required).
--
-- Rollback: supabase/rollbacks/0411_retire_multiplex_legacy_area.down.sql (drops the function; the app's earlier non-atomic route is the
-- previous application version). Hosted state is declared in docs/production/migration-state.json; 0411 sits below the hosted maximum, so its apply needs --include-all.

begin;

set local lock_timeout = '5s';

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
