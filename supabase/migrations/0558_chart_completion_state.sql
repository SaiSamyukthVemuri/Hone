-- ORDER: apply this BEFORE the application change ships
-- 0558 (Sam 18 Dec 2026, item 6): an independent chart-completion state.
--
-- A practitioner marks a chart finished with complete_session_chart and can reopen it, with a reason in words,
-- with reopen_session_chart. Neither command reads or writes an appointment, a bill, a settlement or a payment:
-- appointment completion, chart completion and payment stay three independent facts, so a client can be checked
-- out and the chart finished later.
--
-- Completion is a workflow mark, not a lock. 0159 retired finalized and signed records, so a complete chart stays
-- editable. The first clinical edit after a completion is recorded once as an edited_after_completion event and the
-- chart stays complete. A session's price, appointment link and treatment plan are operational, not clinical.
--
-- Every completion, reopening and post-completion edit is one row in session_chart_events, which no role can change
-- or delete; rows go only with their session (a hard session delete cascades). Each row names, in completion_at, the
-- completion it belongs to, and a unique index keeps one edit mark per completion even when edits run concurrently.
-- Times are wall-clock (clock_timestamp), so an edit whose transaction began before a completion still sorts after
-- it. Existing correction history and audit tables are untouched.
--
-- Sessions that exist when this is applied keep chart_completion_tracked = false (the column is added with a
-- constant false default, which rewrites nothing, then the default becomes true), so older charts are never listed
-- as open.
--
-- Locks: brief ACCESS EXCLUSIVE on sessions for the metadata-only column adds, and SHARE ROW EXCLUSIVE on each table
-- that gains a trigger. The commands lock the session row (FOR NO KEY UPDATE); the edit trigger takes no row lock.
begin;
set local lock_timeout = '5s';

alter table public.sessions
  add column chart_completed_at timestamptz,
  add column chart_completed_by uuid,
  add column chart_completion_tracked boolean not null default false,
  add constraint sessions_chart_completed_by_same_studio_fk
    foreign key (chart_completed_by, studio_id)
    references public.practitioners (id, studio_id) on delete set null (chart_completed_by);
alter table public.sessions alter column chart_completion_tracked set default true;

create table public.session_chart_events (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null,
  session_id uuid not null,
  kind text not null,
  completion_at timestamptz not null,
  actor_practitioner_id uuid,
  reason text,
  created_at timestamptz not null default clock_timestamp(),
  constraint session_chart_events_session_fkey
    foreign key (studio_id, session_id) references public.sessions(studio_id, id) on delete cascade,
  constraint session_chart_events_kind_check
    check (kind in ('completed', 'reopened', 'edited_after_completion')),
  constraint session_chart_events_reason_check
    check (
      (kind = 'reopened' and reason is not null and length(btrim(reason)) between 3 and 500)
      or (kind <> 'reopened' and reason is null)
    )
);
create index session_chart_events_session_idx on public.session_chart_events (session_id, created_at);
create unique index session_chart_events_one_edit_per_completion
  on public.session_chart_events (session_id, completion_at)
  where kind = 'edited_after_completion';

alter table public.session_chart_events enable row level security;
create policy "session_chart_events: members select"
  on public.session_chart_events for select to authenticated
  using (public.is_studio_member(studio_id));
revoke all on table public.session_chart_events from anon;
revoke insert, update, delete, truncate on table public.session_chart_events from anon, authenticated, service_role;
grant select on table public.session_chart_events to authenticated;

create or replace function public.refuse_session_chart_event_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.sessions s where s.id = old.session_id) then
    return old;
  end if;
  raise exception 'Chart completion history cannot be changed or deleted.'
    using errcode = 'insufficient_privilege';
end;
$$;
revoke execute on function public.refuse_session_chart_event_change() from public;
revoke execute on function public.refuse_session_chart_event_change() from anon;
revoke execute on function public.refuse_session_chart_event_change() from service_role;
revoke execute on function public.refuse_session_chart_event_change() from authenticated;

create trigger session_chart_events_append_only
  before update or delete on public.session_chart_events
  for each row execute function public.refuse_session_chart_event_change();

create or replace function public.note_chart_edited_after_completion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operational constant text[] := array[
    'chart_completed_at', 'chart_completed_by', 'chart_completion_tracked',
    'price_paid_cents', 'appointment_id', 'treatment_plan_id'
  ];
  v_new jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  v_old jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  v_key text := tg_argv[0];
  v_session uuid;
  v_studio uuid;
  v_completed_at timestamptz;
  v_actor uuid;
begin
  if tg_table_name = 'sessions' then
    if old.chart_completed_at is null or new.chart_completed_at is null then
      return null;
    end if;
    if (to_jsonb(new) - v_operational) = (to_jsonb(old) - v_operational) then
      return null;
    end if;
    v_session := new.id;
  elsif v_key = 'session_block_id' then
    select b.session_id into v_session
      from public.session_blocks b
     where b.id = coalesce(v_new ->> v_key, v_old ->> v_key)::uuid;
  else
    v_session := coalesce(v_new ->> v_key, v_old ->> v_key)::uuid;
  end if;

  if v_session is null then
    return null;
  end if;

  select s.studio_id, s.chart_completed_at into v_studio, v_completed_at
    from public.sessions s
   where s.id = v_session;
  if v_completed_at is null then
    return null;
  end if;
  if exists (
    select 1 from public.session_chart_events e
     where e.session_id = v_session
       and e.kind = 'edited_after_completion'
       and e.completion_at = v_completed_at
  ) then
    return null;
  end if;

  select p.id into v_actor
    from public.practitioners p
   where p.studio_id = v_studio
     and p.user_id = auth.uid()
     and p.active = true;

  insert into public.session_chart_events (studio_id, session_id, kind, completion_at, actor_practitioner_id, created_at)
  values (v_studio, v_session, 'edited_after_completion', v_completed_at, v_actor, clock_timestamp())
  on conflict (session_id, completion_at) where kind = 'edited_after_completion' do nothing;
  return null;
end;
$$;
revoke execute on function public.note_chart_edited_after_completion() from public;
revoke execute on function public.note_chart_edited_after_completion() from anon;
revoke execute on function public.note_chart_edited_after_completion() from service_role;
revoke execute on function public.note_chart_edited_after_completion() from authenticated;

create trigger sessions_note_chart_edit
  after update on public.sessions
  for each row execute function public.note_chart_edited_after_completion('session');
create trigger session_blocks_note_chart_edit
  after insert or update or delete on public.session_blocks
  for each row execute function public.note_chart_edited_after_completion('session_id');
create trigger session_block_areas_note_chart_edit
  after insert or update or delete on public.session_block_areas
  for each row execute function public.note_chart_edited_after_completion('session_block_id');
create trigger electrolysis_entries_note_chart_edit
  after insert or update or delete on public.electrolysis_entries
  for each row execute function public.note_chart_edited_after_completion('session_id');
create trigger laser_entries_note_chart_edit
  after insert or update or delete on public.laser_entries
  for each row execute function public.note_chart_edited_after_completion('session_id');
create trigger treatment_images_note_chart_edit
  after insert or update or delete on public.treatment_images
  for each row execute function public.note_chart_edited_after_completion('session_id');
create trigger treatment_setup_readings_note_chart_edit
  after insert or update or delete on public.treatment_setup_readings
  for each row execute function public.note_chart_edited_after_completion('session_block_id');

create or replace function public.complete_session_chart(
  p_session_id uuid
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_actor uuid;
  v_completed_at timestamptz;
  v_deleted_at timestamptz;
  v_now timestamptz := clock_timestamp();
begin
  v_studio_id := public.assert_session_studio_for_actor(p_session_id);
  v_actor := public.session_actor_practitioner(v_studio_id);

  select s.chart_completed_at, s.deleted_at into v_completed_at, v_deleted_at
    from public.sessions s
   where s.id = p_session_id
     and s.studio_id = v_studio_id
     for no key update;

  if v_deleted_at is not null then
    raise exception 'A deleted session cannot be finished.' using errcode = 'check_violation';
  end if;
  if v_completed_at is not null then
    return v_completed_at;
  end if;
  if not exists (
    select 1 from public.session_blocks b
     where b.session_id = p_session_id
       and b.deleted_at is null
  ) then
    raise exception 'Save at least one treatment area before finishing the chart.' using errcode = 'check_violation';
  end if;

  update public.sessions s
     set chart_completed_at = v_now,
         chart_completed_by = v_actor
   where s.id = p_session_id
     and s.studio_id = v_studio_id;

  insert into public.session_chart_events (studio_id, session_id, kind, completion_at, actor_practitioner_id, created_at)
  values (v_studio_id, p_session_id, 'completed', v_now, v_actor, v_now);
  return v_now;
end;
$$;
revoke execute on function public.complete_session_chart(uuid) from public;
revoke execute on function public.complete_session_chart(uuid) from anon;
revoke execute on function public.complete_session_chart(uuid) from service_role;
revoke execute on function public.complete_session_chart(uuid) from authenticated;
grant execute on function public.complete_session_chart(uuid) to authenticated;

create or replace function public.reopen_session_chart(
  p_session_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_actor uuid;
  v_completed_at timestamptz;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if length(v_reason) < 3 or length(v_reason) > 500 then
    raise exception 'Say why the chart is being reopened.' using errcode = 'check_violation';
  end if;

  v_studio_id := public.assert_session_studio_for_actor(p_session_id);
  v_actor := public.session_actor_practitioner(v_studio_id);

  select s.chart_completed_at into v_completed_at
    from public.sessions s
   where s.id = p_session_id
     and s.studio_id = v_studio_id
     for no key update;

  if v_completed_at is null then
    raise exception 'This chart is not complete.' using errcode = 'check_violation';
  end if;

  update public.sessions s
     set chart_completed_at = null,
         chart_completed_by = null
   where s.id = p_session_id
     and s.studio_id = v_studio_id;

  insert into public.session_chart_events (studio_id, session_id, kind, completion_at, actor_practitioner_id, reason)
  values (v_studio_id, p_session_id, 'reopened', v_completed_at, v_actor, v_reason);
end;
$$;
revoke execute on function public.reopen_session_chart(uuid, text) from public;
revoke execute on function public.reopen_session_chart(uuid, text) from anon;
revoke execute on function public.reopen_session_chart(uuid, text) from service_role;
revoke execute on function public.reopen_session_chart(uuid, text) from authenticated;
grant execute on function public.reopen_session_chart(uuid, text) to authenticated;

commit;
