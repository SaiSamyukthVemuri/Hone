-- ===========================================================================
-- 0403 (HON-130): the live-draft cap never blocks a retry of a draft that already exists
-- ===========================================================================
--
-- Codex finding on 0399 (APPLIED, FROZEN; this file changes nothing of it): public.client_note_drafts_cap() is a BEFORE INSERT trigger that counts the
-- author's live drafts and refuses at 200. When the first autosave of a practitioner's 200th live draft commits but its response is lost, the retry
-- (expected revision 0) runs `insert ... on conflict do nothing` in public.save_client_note_draft. A BEFORE INSERT row trigger fires BEFORE the conflict
-- is detected, and the count already includes the draft that was just written, so the retry raised 'too many drafts' and could never reach the
-- same-writer acknowledgement. The saver stayed in its error state until another draft ended.
-- RULE: the cap applies only when the insert would CREATE a draft key. If a row for the same (practitioner, client, kind, target) already exists, the
-- insert cannot create anything (it conflicts and does nothing), so it is not counted and not refused. Everything else is 0399's body unchanged: a
-- tombstone insert is never capped, a genuinely new 201st key is still refused, and the revival of a tombstone is still counted by
-- save_client_note_draft itself.
-- One function is re-created (unchanged language, no security definer, pinned search_path); no table, column, policy, trigger or grant changes, and its
-- privileges are re-stated below (revoked from public, anon, authenticated AND service_role: a trigger function is never called directly). Rollback
-- restores the 0399 definition.

begin;
set local lock_timeout = '5s';

create or replace function public.client_note_drafts_cap()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  -- A TOMBSTONE insert (cleared_at set, written by the clear triggers inside a record's own save) is never capped: the clear must not fail.
  -- 0403: nor is an insert for a key that already has a row. That insert conflicts and does nothing, so it creates no draft to count; refusing it
  -- here, before the conflict is detected, would block the same-writer retry acknowledgement at exactly the cap.
  if new.cleared_at is null
     and not exists (
       select 1 from public.client_note_drafts k
       where k.practitioner_id = new.practitioner_id and k.client_id = new.client_id and k.kind = new.kind and k.target = new.target
     )
     and (select count(*) from public.client_note_drafts d where d.practitioner_id = new.practitioner_id and d.cleared_at is null) >= 200 then
    raise exception 'too many drafts for this practitioner' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke all privileges on function public.client_note_drafts_cap() from public, anon, authenticated, service_role;

commit;
