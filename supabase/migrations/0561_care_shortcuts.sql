-- ORDER: apply this BEFORE the application change ships
-- 0561 (HON-135 / HON-152, Sam decision 5, 18 Dec 2026): owner-configured "Care provided" chart shortcuts.
--
-- A shortcut is a short line of care the studio gives (for example "Used HydraPlus post treatment"), set up by the
-- studio owner. It is ONLY EVER A SUGGESTION. Owner configuration decides what a chart offers, never what it records.
-- A care action exists only after a practitioner selects a shortcut and confirms it with the chart's Save, which calls
-- record_session_care_actions with the explicit ids left selected. Nothing else writes one: no trigger, default,
-- completion, checkout, copy-forward or import path, and a one-writer trigger refuses every direct write (the table
-- owner's included) unless the transaction-local setting hone.care_shortcut_writer is set, which only these commands do.
--
-- A care action records an action taken. It is not an observation or a reaction: nothing here touches observation
-- chips, reactions, flags or aftercare.
--
--   studio_care_shortcuts         the owner's list: at most 20 active, unique active label per studio (any case).
--   session_care_actions          one row per confirmed shortcut on a chart. label_snapshot is the label as shown at
--                                 confirmation, so a later rename or archive never changes an old chart. Removal is
--                                 explicit and soft (removed_at, removed_by_practitioner_id): nothing is ever deleted,
--                                 so the row itself is the history of who recorded and who removed it.
--   session_care_action_requests  one row per saved request id, so a retried save after a lost reply records once.
--                                 It keeps a digest of what that request asked for: the same id with other choices is HN409.
--
-- Stale screens: the save sends the set of live care actions the form loaded (p_seen_action_ids). If it differs from
-- the live set, the save raises HN409 ("changed elsewhere") and writes nothing. Owner edits carry the updated_at they
-- loaded and raise HN409 the same way. Reorder must name exactly the active set.
--
-- Scope: every relation is same-studio by composite foreign key. Members of the studio read through RLS; no API role
-- can insert, update or delete. Owner commands require public.is_studio_owner; the record command requires an active
-- practitioner of the session's studio (assert_session_writable, session_actor_practitioner) on a live session that is
-- not deleted and not a legacy finalized or void record. Grants per CLAUDE.md §5:
-- every command is authenticated-only.
begin;
set local lock_timeout = '5s';

create table public.studio_care_shortcuts (
  id                          uuid primary key default gen_random_uuid(),
  studio_id                   uuid not null references public.studios (id) on delete restrict,
  label                       text not null check (label = pg_catalog.btrim(label) and pg_catalog.char_length(label) between 1 and 80),
  sort_order                  integer not null default 0,
  archived_at                 timestamptz,
  created_by_practitioner_id  uuid not null,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  constraint studio_care_shortcuts_id_studio_key unique (id, studio_id),
  constraint studio_care_shortcuts_creator_fk foreign key (created_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict
);
create unique index studio_care_shortcuts_active_label_key
  on public.studio_care_shortcuts (studio_id, lower(label)) where archived_at is null;
create index studio_care_shortcuts_studio_order_idx on public.studio_care_shortcuts (studio_id, sort_order);

create table public.session_care_actions (
  id                          uuid primary key default gen_random_uuid(),
  studio_id                   uuid not null,
  session_id                  uuid not null,
  shortcut_id                 uuid not null,
  label_snapshot              text not null check (pg_catalog.char_length(label_snapshot) between 1 and 80),
  recorded_by_practitioner_id uuid not null,
  recorded_at                 timestamptz not null default now(),
  removed_at                  timestamptz,
  removed_by_practitioner_id  uuid,
  constraint session_care_actions_removed_pair check ((removed_at is null) = (removed_by_practitioner_id is null)),
  constraint session_care_actions_session_fk foreign key (studio_id, session_id)
    references public.sessions (studio_id, id) on delete restrict,
  constraint session_care_actions_shortcut_fk foreign key (shortcut_id, studio_id)
    references public.studio_care_shortcuts (id, studio_id) on delete restrict,
  constraint session_care_actions_recorder_fk foreign key (recorded_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict,
  constraint session_care_actions_remover_fk foreign key (removed_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict
);
create unique index session_care_actions_live_key
  on public.session_care_actions (session_id, shortcut_id) where removed_at is null;
create index session_care_actions_studio_session_idx on public.session_care_actions (studio_id, session_id);

create table public.session_care_action_requests (
  session_id  uuid not null,
  request_id  uuid not null,
  studio_id   uuid not null,
  payload_md5 text not null,
  created_at  timestamptz not null default now(),
  primary key (session_id, request_id),
  constraint session_care_action_requests_session_fk foreign key (studio_id, session_id)
    references public.sessions (studio_id, id) on delete restrict
);

create or replace function public.guard_care_shortcut_writer()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op <> 'DELETE'
     and coalesce(pg_catalog.current_setting('hone.care_shortcut_writer', true), '') = 'on' then
    return new;
  end if;
  raise exception 'Care shortcuts and care actions are written only by their commands.'
    using errcode = 'check_violation';
end;
$$;

create trigger studio_care_shortcuts_one_writer
  before insert or update or delete on public.studio_care_shortcuts
  for each row execute function public.guard_care_shortcut_writer();
create trigger session_care_actions_one_writer
  before insert or update or delete on public.session_care_actions
  for each row execute function public.guard_care_shortcut_writer();
create trigger session_care_action_requests_one_writer
  before insert or update or delete on public.session_care_action_requests
  for each row execute function public.guard_care_shortcut_writer();

-- 0558: care recorded or removed on a finished chart marks it edited, as every other chart table does.
create trigger session_care_actions_note_chart_edit
  after insert or update or delete on public.session_care_actions
  for each row execute function public.note_chart_edited_after_completion('session_id');

alter table public.studio_care_shortcuts enable row level security;
alter table public.session_care_actions enable row level security;
alter table public.session_care_action_requests enable row level security;

create policy "studio_care_shortcuts_member_select" on public.studio_care_shortcuts
  for select to authenticated using (public.is_studio_member(studio_id));
create policy "session_care_actions_member_select" on public.session_care_actions
  for select to authenticated using (public.is_studio_member(studio_id));

revoke all on public.studio_care_shortcuts from public, anon, authenticated, service_role;
revoke all on public.session_care_actions from public, anon, authenticated, service_role;
revoke all on public.session_care_action_requests from public, anon, authenticated, service_role;
grant select on public.studio_care_shortcuts, public.session_care_actions to authenticated, service_role;

create or replace function public.create_studio_care_shortcut(
  p_studio_id uuid,
  p_label     text
)
returns table (result text, shortcut_id uuid)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_label text := pg_catalog.btrim(coalesce(p_label, ''));
  v_actor uuid;
  v_next  integer;
  v_id    uuid;
begin
  if auth.uid() is null or p_studio_id is null or not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid;
    return;
  end if;
  v_actor := public.session_actor_practitioner(p_studio_id);
  if pg_catalog.char_length(v_label) not between 1 and 80 then
    return query select 'invalid_label'::text, null::uuid;
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('hone.care_shortcuts:' || p_studio_id::text, 0));
  if exists (
    select 1 from public.studio_care_shortcuts s
     where s.studio_id = p_studio_id and s.archived_at is null and lower(s.label) = lower(v_label)
  ) then
    return query select 'duplicate'::text, null::uuid;
    return;
  end if;
  if (select count(*) from public.studio_care_shortcuts s where s.studio_id = p_studio_id and s.archived_at is null) >= 20 then
    return query select 'limit'::text, null::uuid;
    return;
  end if;

  select coalesce(max(s.sort_order), 0) + 1 into v_next
    from public.studio_care_shortcuts s where s.studio_id = p_studio_id;
  perform pg_catalog.set_config('hone.care_shortcut_writer', 'on', true);
  insert into public.studio_care_shortcuts (studio_id, label, sort_order, created_by_practitioner_id)
  values (p_studio_id, v_label, v_next, v_actor)
  returning id into v_id;
  perform pg_catalog.set_config('hone.care_shortcut_writer', '', true);
  return query select 'created'::text, v_id;
end;
$$;

create or replace function public.rename_studio_care_shortcut(
  p_shortcut_id         uuid,
  p_expected_updated_at timestamptz,
  p_label               text
)
returns table (result text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_label    text := pg_catalog.btrim(coalesce(p_label, ''));
  v_studio   uuid;
  v_current  text;
  v_updated  timestamptz;
  v_archived timestamptz;
begin
  select s.studio_id into v_studio from public.studio_care_shortcuts s where s.id = p_shortcut_id;
  if v_studio is null or auth.uid() is null or not public.is_studio_owner(v_studio) then
    return query select case when v_studio is not null and auth.uid() is not null and public.is_studio_member(v_studio)
                             then 'not_owner' else 'not_found' end::text;
    return;
  end if;
  perform public.session_actor_practitioner(v_studio);
  if pg_catalog.char_length(v_label) not between 1 and 80 then
    return query select 'invalid_label'::text;
    return;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('hone.care_shortcuts:' || v_studio::text, 0));
  select s.label, s.updated_at, s.archived_at into v_current, v_updated, v_archived
    from public.studio_care_shortcuts s where s.id = p_shortcut_id for update;
  if v_updated is distinct from p_expected_updated_at then
    raise exception 'This shortcut was changed elsewhere.' using errcode = 'HN409';
  end if;
  if v_current = v_label then
    return query select 'unchanged'::text;
    return;
  end if;
  if v_archived is null and exists (
    select 1 from public.studio_care_shortcuts s
     where s.studio_id = v_studio and s.archived_at is null and s.id <> p_shortcut_id and lower(s.label) = lower(v_label)
  ) then
    return query select 'duplicate'::text;
    return;
  end if;

  perform pg_catalog.set_config('hone.care_shortcut_writer', 'on', true);
  update public.studio_care_shortcuts s set label = v_label, updated_at = pg_catalog.clock_timestamp() where s.id = p_shortcut_id;
  perform pg_catalog.set_config('hone.care_shortcut_writer', '', true);
  return query select 'renamed'::text;
end;
$$;

create or replace function public.set_studio_care_shortcut_archived(
  p_shortcut_id         uuid,
  p_expected_updated_at timestamptz,
  p_archived            boolean
)
returns table (result text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_studio   uuid;
  v_label    text;
  v_updated  timestamptz;
  v_archived timestamptz;
  v_next     integer;
begin
  if p_archived is null then
    raise exception 'set_studio_care_shortcut_archived: p_archived is required' using errcode = '22004';
  end if;
  select s.studio_id into v_studio from public.studio_care_shortcuts s where s.id = p_shortcut_id;
  if v_studio is null or auth.uid() is null or not public.is_studio_owner(v_studio) then
    return query select case when v_studio is not null and auth.uid() is not null and public.is_studio_member(v_studio)
                             then 'not_owner' else 'not_found' end::text;
    return;
  end if;
  perform public.session_actor_practitioner(v_studio);

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('hone.care_shortcuts:' || v_studio::text, 0));
  select s.label, s.updated_at, s.archived_at into v_label, v_updated, v_archived
    from public.studio_care_shortcuts s where s.id = p_shortcut_id for update;
  if v_updated is distinct from p_expected_updated_at then
    raise exception 'This shortcut was changed elsewhere.' using errcode = 'HN409';
  end if;
  if p_archived = (v_archived is not null) then
    return query select 'unchanged'::text;
    return;
  end if;

  if not p_archived then
    if exists (
      select 1 from public.studio_care_shortcuts s
       where s.studio_id = v_studio and s.archived_at is null and lower(s.label) = lower(v_label)
    ) then
      return query select 'duplicate'::text;
      return;
    end if;
    if (select count(*) from public.studio_care_shortcuts s where s.studio_id = v_studio and s.archived_at is null) >= 20 then
      return query select 'limit'::text;
      return;
    end if;
    select coalesce(max(s.sort_order), 0) + 1 into v_next
      from public.studio_care_shortcuts s where s.studio_id = v_studio;
  end if;

  perform pg_catalog.set_config('hone.care_shortcut_writer', 'on', true);
  update public.studio_care_shortcuts s
     set archived_at = case when p_archived then pg_catalog.clock_timestamp() else null end,
         sort_order  = coalesce(v_next, s.sort_order),
         updated_at  = pg_catalog.clock_timestamp()
   where s.id = p_shortcut_id;
  perform pg_catalog.set_config('hone.care_shortcut_writer', '', true);
  return query select case when p_archived then 'archived' else 'restored' end::text;
end;
$$;

create or replace function public.reorder_studio_care_shortcuts(
  p_studio_id   uuid,
  p_ordered_ids uuid[]
)
returns table (result text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_active uuid[];
  v_given  uuid[];
begin
  if auth.uid() is null or p_studio_id is null or not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text;
    return;
  end if;
  perform public.session_actor_practitioner(p_studio_id);
  if p_ordered_ids is null then
    raise exception 'reorder_studio_care_shortcuts: p_ordered_ids is required' using errcode = '22004';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('hone.care_shortcuts:' || p_studio_id::text, 0));
  select coalesce(array_agg(s.id order by s.id), '{}') into v_active
    from public.studio_care_shortcuts s where s.studio_id = p_studio_id and s.archived_at is null;
  select coalesce(array_agg(x order by x), '{}') into v_given from unnest(p_ordered_ids) x;
  if v_given is distinct from v_active then
    raise exception 'The shortcut list was changed elsewhere.' using errcode = 'HN409';
  end if;

  perform pg_catalog.set_config('hone.care_shortcut_writer', 'on', true);
  update public.studio_care_shortcuts s
     set sort_order = o.pos
    from unnest(p_ordered_ids) with ordinality as o(id, pos)
   where s.id = o.id and s.studio_id = p_studio_id;
  perform pg_catalog.set_config('hone.care_shortcut_writer', '', true);
  return query select 'reordered'::text;
end;
$$;

create or replace function public.record_session_care_actions(
  p_session_id        uuid,
  p_client_id         uuid,
  p_seen_action_ids   uuid[],
  p_add_shortcut_ids  uuid[],
  p_add_labels        text[],
  p_remove_action_ids uuid[],
  p_request_id        uuid
)
returns table (result text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_studio uuid;
  v_actor  uuid;
  v_live   uuid[];
  v_seen   uuid[];
  v_add    uuid[];
  v_remove uuid[];
  v_md5    text;
begin
  if p_seen_action_ids is null or p_add_shortcut_ids is null or p_add_labels is null or p_remove_action_ids is null
     or p_request_id is null then
    raise exception 'record_session_care_actions: every argument is required' using errcode = '22004';
  end if;
  -- Each added shortcut id comes with the wording the practitioner saw, in the same position.
  if pg_catalog.cardinality(p_add_shortcut_ids) <> pg_catalog.cardinality(p_add_labels)
     or exists (select 1 from unnest(p_add_labels) l where l is null) then
    raise exception 'record_session_care_actions: one shown label per added shortcut' using errcode = '22023';
  end if;
  v_studio := public.assert_session_writable(p_session_id, p_client_id);
  v_actor := public.session_actor_practitioner(v_studio);
  if not exists (
    select 1 from public.sessions s
     where s.id = p_session_id and s.deleted_at is null and s.record_status not in ('finalized', 'void')
  ) then
    raise exception 'Session not found or not writable by this practitioner.' using errcode = 'check_violation';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('hone.session_care_actions:' || p_session_id::text, 0));
  select coalesce(array_agg(x order by x), '{}') into v_seen from (select distinct unnest(p_seen_action_ids) as x) d;
  select coalesce(array_agg(x order by x), '{}') into v_add from (select distinct unnest(p_add_shortcut_ids) as x) d;
  select coalesce(array_agg(x order by x), '{}') into v_remove from (select distinct unnest(p_remove_action_ids) as x) d;
  select pg_catalog.md5(v_seen::text || '|' || v_remove::text || '|' || coalesce(pg_catalog.string_agg(
           pg_catalog.quote_literal(x.id::text) || '=' || pg_catalog.quote_literal(x.label), ',' order by x.id, x.label), ''))
    into v_md5
    from (select distinct u.id, u.label from unnest(p_add_shortcut_ids, p_add_labels) as u(id, label)) x;
  if exists (
    select 1 from public.session_care_action_requests r
     where r.session_id = p_session_id and r.request_id = p_request_id
  ) then
    if exists (
      select 1 from public.session_care_action_requests r
       where r.session_id = p_session_id and r.request_id = p_request_id and r.payload_md5 = v_md5
    ) then
      return query select 'already_saved'::text;
      return;
    end if;
    raise exception 'This save was already sent with other choices.' using errcode = 'HN409';
  end if;

  select coalesce(array_agg(a.id order by a.id), '{}') into v_live
    from public.session_care_actions a where a.session_id = p_session_id and a.removed_at is null;
  if v_seen is distinct from v_live then
    raise exception 'The care provided on this chart was changed elsewhere.' using errcode = 'HN409';
  end if;
  if exists (select 1 from unnest(v_remove) r where not (r = any (v_live))) then
    raise exception 'The care provided on this chart was changed elsewhere.' using errcode = 'HN409';
  end if;
  if pg_catalog.cardinality(v_add) = 0 and pg_catalog.cardinality(v_remove) = 0 then
    return query select 'unchanged'::text;
    return;
  end if;

  perform 1 from public.studio_care_shortcuts s where s.id = any (v_add) for share;
  if exists (
    select 1 from unnest(v_add) x
     where not exists (
       select 1 from public.studio_care_shortcuts s
        where s.id = x and s.studio_id = v_studio and s.archived_at is null
     )
  ) then
    return query select 'shortcut_unavailable'::text;
    return;
  end if;
  if exists (
    select 1 from unnest(p_add_shortcut_ids, p_add_labels) as x(id, label)
      join public.studio_care_shortcuts s on s.id = x.id
     where s.label is distinct from x.label
  ) then
    return query select 'shortcut_changed'::text;
    return;
  end if;
  if exists (
    select 1 from public.session_care_actions a
     where a.session_id = p_session_id and a.removed_at is null
       and a.shortcut_id = any (v_add) and not (a.id = any (v_remove))
  ) then
    return query select 'duplicate'::text;
    return;
  end if;

  perform pg_catalog.set_config('hone.care_shortcut_writer', 'on', true);
  update public.session_care_actions a
     set removed_at = pg_catalog.clock_timestamp(),
         removed_by_practitioner_id = v_actor
   where a.session_id = p_session_id and a.removed_at is null and a.id = any (v_remove);
  insert into public.session_care_actions (studio_id, session_id, shortcut_id, label_snapshot, recorded_by_practitioner_id)
  select v_studio, p_session_id, s.id, s.label, v_actor
    from public.studio_care_shortcuts s
   where s.id = any (v_add) and s.studio_id = v_studio;
  insert into public.session_care_action_requests (session_id, request_id, studio_id, payload_md5)
  values (p_session_id, p_request_id, v_studio, v_md5);
  perform pg_catalog.set_config('hone.care_shortcut_writer', '', true);
  return query select 'saved'::text;
end;
$$;

revoke all on function public.guard_care_shortcut_writer() from public, anon, authenticated, service_role;

revoke execute on function public.create_studio_care_shortcut(uuid, text) from public;
revoke execute on function public.create_studio_care_shortcut(uuid, text) from anon;
revoke execute on function public.create_studio_care_shortcut(uuid, text) from service_role;
grant execute on function public.create_studio_care_shortcut(uuid, text) to authenticated;

revoke execute on function public.rename_studio_care_shortcut(uuid, timestamptz, text) from public;
revoke execute on function public.rename_studio_care_shortcut(uuid, timestamptz, text) from anon;
revoke execute on function public.rename_studio_care_shortcut(uuid, timestamptz, text) from service_role;
grant execute on function public.rename_studio_care_shortcut(uuid, timestamptz, text) to authenticated;

revoke execute on function public.set_studio_care_shortcut_archived(uuid, timestamptz, boolean) from public;
revoke execute on function public.set_studio_care_shortcut_archived(uuid, timestamptz, boolean) from anon;
revoke execute on function public.set_studio_care_shortcut_archived(uuid, timestamptz, boolean) from service_role;
grant execute on function public.set_studio_care_shortcut_archived(uuid, timestamptz, boolean) to authenticated;

revoke execute on function public.reorder_studio_care_shortcuts(uuid, uuid[]) from public;
revoke execute on function public.reorder_studio_care_shortcuts(uuid, uuid[]) from anon;
revoke execute on function public.reorder_studio_care_shortcuts(uuid, uuid[]) from service_role;
grant execute on function public.reorder_studio_care_shortcuts(uuid, uuid[]) to authenticated;

revoke execute on function public.record_session_care_actions(uuid, uuid, uuid[], uuid[], text[], uuid[], uuid) from public;
revoke execute on function public.record_session_care_actions(uuid, uuid, uuid[], uuid[], text[], uuid[], uuid) from anon;
revoke execute on function public.record_session_care_actions(uuid, uuid, uuid[], uuid[], text[], uuid[], uuid) from service_role;
grant execute on function public.record_session_care_actions(uuid, uuid, uuid[], uuid[], text[], uuid[], uuid) to authenticated;

commit;
