-- ===========================================================================
-- 0401 (HON-130): a stale budget Save must not end a NEWER live budget draft
-- ===========================================================================
--
-- Codex P2 on 0399 (APPLIED, FROZEN; this file changes nothing of it): two tabs share budget draft generation G. Tab A saves G, then autosaves new
-- edits as generation H. Tab B then saves its stale G; the budget clear trigger, which has no double-save refusal on purpose (a budget is one overwrite
-- row), ended the live row H and deleted its text although neither final Save contained it.
--
-- THE ONLY CHANGE: public.client_note_drafts_clear_on_budget() leaves the live row alone when the Save names a generation that differs from the live
-- row's generation. Every other path (no generation named, the matching generation, a tombstone, the create path) is byte-identical to 0399.
-- No table, column, policy, grant or other function changes. The function is re-created with the same SECURITY DEFINER and pinned search_path and its
-- privileges are re-stated below (revoked from public, anon, authenticated AND service_role: it is a trigger function and is never called directly).
-- Rollback is the 0399 definition of the same function.

begin;
set local lock_timeout = '5s';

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

revoke all privileges on function public.client_note_drafts_clear_on_budget() from public, anon, authenticated, service_role;

commit;
