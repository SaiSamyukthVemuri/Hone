-- ROLLBACK of 0401 r2: restore the 0399 definitions of public.client_note_drafts_guard(), public.client_note_drafts_clear_on_note() and
-- public.client_note_drafts_clear_on_budget() (a Save naming no generation ends the live draft again, a stale Save ends a newer live draft again, and
-- every update refreshes the retention clock). Nothing else changed in 0401, so nothing else is undone.
-- After a down and then an up, extra ended_generations entries stay on live rows: data only, at most 8 per row, harmless.
-- Autosave must be OFF (client_note_draft_enabled_studios empty) while this is in force.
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
  v_create := exists (select 1 from public.client_note_draft_enabled_studios e where e.studio_id = new.studio_id);
  loop
    v_try := v_try + 1;
    select d.* into v_row from public.client_note_drafts d
    where d.practitioner_id = new.updated_by_practitioner_id and d.client_id = new.client_id and d.kind = 'budget' and d.target = 'current'
    for update;
    if found then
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
