-- 0411 (HON-8, #1935; local draft, NOT applied anywhere hosted): retire a legacy treatment area for the MultiPlex switch in ONE transaction.
--
-- THE GAP. The switch's retire (convert-multiplex-actions.ts `retireLegacyArea`) read the earlier area's version and its live pass ids, refused
-- when anything unseen existed, voided the seen passes one by one, read again, then called soft_delete_session_block (0166). Every step was its
-- own round-trip, so another tab's write could land between the LAST read and the void or the retire: an added pass (add_electrolysis_pass
-- writes only the entries, so the block's version does not move), an area edit, a re-finish. The retire then voided or hid work the
-- practitioner never saw.
--
-- THE FIX. One command does the check AND the retire under the block's row lock:
--   * the caller sends the version it saw (`p_expected_updated_at`), the EXACT set of live pass ids it saw (`p_seen_pass_ids`) and the EXACT set of
--     machine-settings capture ids it saw on the area (`p_seen_capture_ids`);
--   * the block row is locked FOR UPDATE (live or retired), then, under that lock:
--       - a moved version, a block that has gained a machine identity, ANY live pass outside the seen set, or ANY capture outside the seen capture
--         set -> 'changed', NOTHING written;
--       - otherwise exactly the seen live passes are voided and the block is soft-retired, both with `p_reason`, in this transaction -> 'retired';
--   * a block this switch already retired (delete_reason = p_reason) -> 'already_retired', nothing written (a retry after a lost answer);
--     a block retired by anything else -> 'changed' (another tab removed it; the practitioner reloads).
-- Refusal is a RETURN value, not an exception: every check runs before any write, so 'changed' proves nothing was written, and the app can tell
-- it apart from a failure (which rolls the whole transaction back and is retried).
--
-- CAPTURES (0223). The direct capture commands, record_treatment_setup_group and record_treatment_setup_submission, write to a block WITHOUT moving
-- its version: they take FOR SHARE on the session and then the block (assert_setup_scope) and insert captures and their readings. So the version
-- check cannot see one, and a capture recorded on the area after the caller's view would be hidden with the area. The seen-capture set closes that
-- exactly as the seen-pass set does for passes. Captures are the whole unit: a capture is immutable and never voided (no deleted_at, 0223 refuses
-- an update), and every reading carries a NOT NULL composite foreign key to its capture, so "every capture on this block was seen" covers every
-- reading on it. A submission row holds no readings of its own: it only groups the captures it produced. Nothing here writes a capture.
--
-- WHY THE GAP CANNOT REOPEN. Every writer that can add or change work on a live block takes a lock on the block row that conflicts with this
-- command's FOR UPDATE, and requires the block live after taking it: add_electrolysis_pass and update_block_with_entry go through
-- assert_block_in_session (0166: FOR UPDATE, deleted_at is null); the machine identity / capture wrapper locks the block (0310) and moves updated_at;
-- the 0223 capture commands take FOR SHARE on the block and then re-read it requiring deleted_at is null in a later statement. So a concurrent
-- writer either commits BEFORE this command takes the lock (its pass or capture is outside the seen set, or the version moved: refused) or waits
-- for it and then finds the block retired (its own command refuses). READ COMMITTED: each statement below takes a fresh snapshot after the lock is
-- held, so a writer that committed while this command waited is seen.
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
-- previous application version). Migration max 0404 -> 0411 (0405-0410 are claimed by held PRs).

begin;

set local lock_timeout = '5s';

create or replace function public.retire_multiplex_legacy_area(
  p_session_id          uuid,
  p_client_id           uuid,
  p_block_id            uuid,
  p_expected_updated_at timestamptz,
  p_seen_pass_ids       uuid[],
  p_seen_capture_ids    uuid[],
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

  -- ONLY A LEGACY AREA is retired here, and only at the version the caller saw.
  if v_block.machine_profile_id is not null
     or v_block.studio_machine_id is not null
     or p_expected_updated_at is null
     or v_block.updated_at is distinct from p_expected_updated_at then
    return 'changed';
  end if;

  -- A live pass the caller did NOT see (another tab's) is never voided: refuse, nothing written.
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

  -- A machine-settings capture the caller did NOT see (another tab's, 0223) is never hidden with the area: refuse, nothing written. A missing set
  -- is the empty set, so an area holding any capture is refused unless the caller names it.
  if exists (
    select 1
      from public.treatment_setup_captures c
     where c.session_block_id = p_block_id
       and not (c.id = any (coalesce(p_seen_capture_ids, '{}'::uuid[])))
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

comment on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], uuid[], text) is
  'HON-8 (0411): atomic check-and-retire of a legacy area for the MultiPlex switch. Under the block row lock: refuses (''changed'', nothing written) when the version moved, the block gained a machine identity, a live pass is outside the seen set, or a machine-settings capture is outside the seen capture set; otherwise voids exactly the seen passes and soft-retires the block in one transaction (''retired''). ''already_retired'' when this switch''s retire already committed.';

revoke execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], uuid[], text) from public;
revoke execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], uuid[], text) from anon;
revoke execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], uuid[], text) from authenticated;
revoke execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], uuid[], text) from service_role;

grant execute on function public.retire_multiplex_legacy_area(uuid, uuid, uuid, timestamptz, uuid[], uuid[], text) to authenticated;

commit;
