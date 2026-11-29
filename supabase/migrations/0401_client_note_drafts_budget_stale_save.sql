-- ===========================================================================
-- 0401 (HON-130): a stale budget Save must not end a NEWER live budget draft
-- ===========================================================================
--
-- Codex P2 on 0399 (APPLIED, FROZEN; this file changes nothing of it): two tabs share budget draft generation G. Tab A saves G, then autosaves new
-- edits as generation H. Tab B then saves its stale G; the budget clear trigger, which has no double-save refusal on purpose (a budget is one overwrite
-- row), ended the live row H and deleted its text although neither final Save contained it.
--
-- CHANGE 2 (Privacy, retention): public.client_note_drafts_guard() keeps the row's own updated_at and expires_at when an update changes nothing but
-- ended_generations, so a stale Save cannot restart a live draft's 14-day clock without an edit. No 0399 path updates only ended_generations
-- (discard, the note trigger and the budget trigger all also end the lifecycle), so every other update refreshes both exactly as before.
-- CHANGE 1: public.client_note_drafts_clear_on_budget() leaves the live row alone when the Save names a generation that differs from the live
-- row's generation. Every other path (no generation named, the matching generation, a tombstone, the create path) is byte-identical to 0399.
-- No table, column, policy, grant or other function changes. Both functions are re-created with their unchanged language, SECURITY DEFINER where it was, and pinned search_path, and their
-- privileges are re-stated below (revoked from public, anon, authenticated AND service_role: it is a trigger function and is never called directly).
-- Rollback restores the 0399 definition of both functions. After a down and then an up, extra ended_generations entries may remain on live rows
-- (data only, at most 8 per row, never read as text, harmless).

begin;
set local lock_timeout = '5s';

create or replace function public.client_note_drafts_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.updated_at := now();
    new.expires_at := now() + public.client_note_draft_retention();
    new.revision := 1;
    return new;
  end if;
  if new.client_id is distinct from old.client_id
     or new.practitioner_id is distinct from old.practitioner_id
     or new.kind is distinct from old.kind
     or new.target is distinct from old.target
     or new.created_at is distinct from old.created_at then
    raise exception 'client_note_drafts key and created_at are immutable' using errcode = 'check_violation';
  end if;
  -- 0401 (HON-130): an update that changes NOTHING but the remembered ended generations is bookkeeping, not an edit. It must not restart the
  -- retention clock (the sweep deletes on updated_at: "deleted after 14 days without edits"), so it keeps the row's own timestamps.
  if new.fields is not distinct from old.fields
     and new.generation is not distinct from old.generation
     and new.revision is not distinct from old.revision
     and new.cleared_at is not distinct from old.cleared_at
     and new.writer is not distinct from old.writer
     and new.ended_generation is not distinct from old.ended_generation
     and new.updated_at is not distinct from old.updated_at
     and new.expires_at is not distinct from old.expires_at then
    return new; -- the timestamps are exactly the row's own: the statement did not set them, and they are not refreshed
  end if;
  new.updated_at := now();
  new.expires_at := now() + public.client_note_draft_retention();
  return new;
end;
$$;

create or replace function public.client_note_drafts_clear_on_budget()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_set uuid;
  v_row public.client_note_drafts%rowtype;
  v_id uuid;
  v_try integer := 0;
  v_create boolean;
begin
  begin
    v_set := nullif(pg_catalog.current_setting('hone.draft_generation', true), '')::uuid;
  exception when others then
    v_set := null;
  end;
  v_create := exists (select 1 from public.client_note_draft_enabled_studios e where e.studio_id = new.studio_id);
  loop
    v_try := v_try + 1;
    select d.* into v_row from public.client_note_drafts d
    where d.practitioner_id = new.updated_by_practitioner_id and d.client_id = new.client_id and d.kind = 'budget' and d.target = 'current'
    for update;
    if found then
      -- 0401 (HON-130): a Save that names a generation OTHER than the live row's own is a stale tab's Save (the row has since moved on to a newer
      -- generation by autosave). Its text was never in that Save, so it must not end the newer draft: the live row's text, generation and revision
      -- stay as they are. The submitted generation IS over, though (its record was just saved), so it is remembered as ended: a delayed autosave of
      -- it can then never revive text from an already-saved lifecycle. Same call as the tombstone path below (newest last, at most 8).
      -- No generation named (NULL), a matching generation, or a tombstone row all take the unchanged path below.
      if v_set is not null and v_row.cleared_at is null and v_row.generation is not null and v_row.generation <> v_set then
        if not (v_set = any (coalesce(v_row.ended_generations, '{}'::uuid[]))) then -- already remembered: write nothing
          update public.client_note_drafts d
             set ended_generations = public.client_note_draft_remember_ended(v_row.ended_generations, v_set, null)
           where d.id = v_row.id;
        end if;
        exit;
      end if;
      update public.client_note_drafts d
         set fields = null, revision = d.revision + 1, cleared_at = pg_catalog.now(), writer = null, generation = null,
             ended_generation = case when v_row.cleared_at is null then coalesce(v_set, v_row.generation) else coalesce(v_row.ended_generation, v_set) end,
             ended_generations = public.client_note_draft_remember_ended(v_row.ended_generations, v_set, v_row.generation)
       where d.id = v_row.id;
      exit;
    elsif v_create then
      insert into public.client_note_drafts as d (studio_id, client_id, practitioner_id, kind, target, fields, writer, cleared_at, ended_generation, ended_generations)
      values (new.studio_id, new.client_id, new.updated_by_practitioner_id, 'budget', 'current', null, null, pg_catalog.now(), v_set,
              public.client_note_draft_remember_ended('{}'::uuid[], v_set, null))
      on conflict (practitioner_id, client_id, kind, target) do nothing
      returning d.id into v_id;
      exit when found;
      if v_try >= 3 then
        raise exception 'note draft could not be cleared' using errcode = 'HN130';
      end if;
    else
      exit;
    end if;
  end loop;
  return new;
exception when others then
  raise exception 'note draft could not be cleared' using errcode = 'HN130';
end;
$$;

revoke all privileges on function public.client_note_drafts_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.client_note_drafts_clear_on_budget() from public, anon, authenticated, service_role;

commit;
