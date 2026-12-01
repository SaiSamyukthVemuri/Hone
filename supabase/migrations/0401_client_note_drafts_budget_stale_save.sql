-- ===========================================================================
-- 0401 (HON-130) r2: a Save ends ONLY the draft whose generation it names
-- ===========================================================================
--
-- Codex findings on 0399 (APPLIED, FROZEN; this file changes nothing of it): the two clear triggers ended the author's live draft in cases where the
-- Save had never seen that draft's text.
--   (a) MBwC / LsZJ: a Save that names NO generation (the session chart, a failed draft read, any caller without draft context) still cleared the
--       author's live row (ending coalesce(v_set, the live row's own generation)) and, in an enabled studio with no row, created an empty tombstone.
--   (b) Budget (earlier P2): two tabs share generation G; tab A saves G and autosaves new edits as H; tab B's stale Save of G ended H.
-- RULE (Sam, 29 Nov 2026), identical in both triggers: a Save ends ONLY the draft whose generation it names.
--   1. No generation named: the trigger does nothing at all. It ends no live row and creates no tombstone.
--   2. A generation named that matches the live row (or the row is a tombstone, or there is no row): unchanged from 0399, the lifecycle ends.
--   3. A generation named that DIFFERS from a live row's own: a stale Save from another tab. The newer draft is left exactly as it is (text, generation,
--      revision); the submitted generation is remembered as ended, so a delayed autosave of it can never revive text from an already-saved lifecycle.
--   The note trigger keeps 0399's double-save refusal (HN131) first: a Save of a generation that already ended is refused and the insert rolls back.
-- CHANGE (Privacy, retention): public.client_note_drafts_guard() keeps the row's own updated_at and expires_at when an update changes nothing but
-- ended_generations, so a stale Save cannot restart a live draft's 14-day clock without an edit. No 0399 path updates only ended_generations
-- (discard and the clear paths all also end the lifecycle), so every other update refreshes both exactly as before.
-- Three functions are re-created (unchanged language, SECURITY DEFINER where it was, pinned search_path); no table, column, policy, trigger or grant
-- changes, and their privileges are re-stated below (revoked from public, anon, authenticated AND service_role: they are trigger functions and are
-- never called directly). Rollback restores the 0399 definition of all three. After a down and then an up, extra ended_generations entries may remain
-- on live rows (data only, at most 8 per row, never read as text, harmless).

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

create or replace function public.client_note_drafts_clear_on_note()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target text := coalesce(new.supersedes_note_id::text, 'new');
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
  -- 0401 r2 (HON-130): a Save that names no generation never saw any draft, so it ends nothing and creates no tombstone.
  if v_set is null then
    return new;
  end if;
  -- Rows are CREATED only for an ENABLED studio (autosave off leaves no row at all) and hold no text, only ids and a revision.
  v_create := new.kind in ('consultation', 'skin_hair_analysis')
    and exists (select 1 from public.client_note_draft_enabled_studios e where e.studio_id = new.studio_id);
  loop
    v_try := v_try + 1;
    select d.* into v_row from public.client_note_drafts d
    where d.practitioner_id = new.practitioner_id and d.client_id = new.client_id and d.kind = new.kind and d.target = v_target
    for update;
    if found then
      -- r4: refused when the named generation is ANY lifecycle this key has ended, whether the row is now a tombstone or has been revived by
      -- another draft (the revival keeps the set). A Save of a generation that was never ended is not refused (Insurance P3, r3).
      if v_set is not null and v_set = any(v_row.ended_generations) then
        raise exception 'note draft already ended' using errcode = 'HN131';
      end if;
      -- 0401 r2 (HON-130): a Save naming a generation OTHER than the live row's own is a stale tab's Save (the row has since moved on to a newer
      -- generation by autosave, here or in another window). Its text was never in that Save, so it must not end the newer draft: the live row's text,
      -- generation and revision stay as they are, and the submitted generation (its note was just saved) is remembered as ended (newest last, at most 8).
      -- A matching generation or a tombstone row takes the unchanged path below. v_set is known not to be in ended_generations here (HN131 above).
      if v_row.cleared_at is null and v_row.generation is not null and v_row.generation <> v_set then
        update public.client_note_drafts d
           set ended_generations = public.client_note_draft_remember_ended(v_row.ended_generations, v_set, null)
         where d.id = v_row.id;
        exit;
      end if;
      update public.client_note_drafts d
         set fields = null, revision = d.revision + 1, cleared_at = pg_catalog.now(), writer = null, generation = null,
             ended_generation = case when v_row.cleared_at is null then coalesce(v_set, v_row.generation) else coalesce(v_row.ended_generation, v_set) end,
             ended_generations = public.client_note_draft_remember_ended(v_row.ended_generations, v_set, v_row.generation)
       where d.id = v_row.id;
      exit;
    elsif v_create then
      insert into public.client_note_drafts as d (studio_id, client_id, practitioner_id, kind, target, target_note_id, fields, writer, cleared_at, ended_generation, ended_generations)
      values (new.studio_id, new.client_id, new.practitioner_id, new.kind, v_target, new.supersedes_note_id, null, null, pg_catalog.now(), v_set,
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
exception
  when sqlstate 'HN131' then
    raise;
  when others then
    raise exception 'note draft could not be cleared' using errcode = 'HN130';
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
  -- 0401 r2 (HON-130): a Save that names no generation never saw any draft, so it ends nothing and creates no tombstone.
  if v_set is null then
    return new;
  end if;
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
      -- A matching generation or a tombstone row takes the unchanged path below. (No generation named never reaches here: see the early return.)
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
revoke all privileges on function public.client_note_drafts_clear_on_note() from public, anon, authenticated, service_role;
revoke all privileges on function public.client_note_drafts_clear_on_budget() from public, anon, authenticated, service_role;

commit;
