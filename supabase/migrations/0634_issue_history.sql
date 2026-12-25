-- ORDER: apply this BEFORE the application change ships
-- 0634: Operations shows problems grouped by cause. This keeps who closed a group, with which note, and who opened it again.
-- Needs 0067 (ops_alerts) and 0599 (the audit command). It adds one table and two commands and changes no existing row.
-- An alert row is never deleted. Closing a group closes exactly the alerts that were on the screen, so a newer one opens the group again.
-- Opening again clears only what that one closing wrote. If another open alert already stands for the same thing, the old one stays closed.
-- Everything is for the server only, and each command writes its own audit row in the same step.
-- Rollback: supabase/rollbacks/0634_issue_history.down.sql. It stops while history is recorded here.
-- Proved in tests/db/issue-history-0634.db.test.ts.
begin;
set local lock_timeout = '5s';

-- What this file expects to find. With anything else it stops before it changes something.
do $$
declare f record;
begin
  for f in select * from (values
    ('public.hone_commercial_audit(uuid, text, uuid, text, text, text, jsonb)', 'a6c78c67574b08dd2141ce1cfcbafbc8'),
    ('public.platform_rollout_check_actor(uuid, text)', '0b708822b419f2fc6785ac7a92e4bb0c')) v(name, body) loop
    if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure(f.name)) is distinct from f.body then
      raise exception '0634: % is not the text this file expects to find', f.name using errcode = '23514';
    end if;
  end loop;
  for f in select n.tbl || '.' || c.col as name from (values
    ('ops_alerts', '{id,message,resolution_note,resolved_at}')) n(tbl, cols), unnest(n.cols::text[]) c(col)
    where not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.' || n.tbl) and a.attname = c.col and a.attnum > 0 and not a.attisdropped) loop
    raise exception '0634: % is missing', f.name using errcode = '23514';
  end loop;
end $$;

create table public.hone_issue_actions (
  id             uuid primary key default gen_random_uuid(),
  cause          text not null check (cause ~ '^[a-z0-9_:.-]{1,120}$'),
  action         text not null check (action in ('resolved', 'reopened')),
  note           text not null check (length(btrim(note)) between 1 and 500),
  alert_ids      uuid[] not null check (cardinality(alert_ids) between 1 and 1000),
  reopens        uuid unique references public.hone_issue_actions(id) on delete restrict,
  acted_at       timestamptz not null default now(),
  acted_by       uuid not null,
  acted_by_email text not null,
  check ((action = 'reopened') = (reopens is not null))
);
create index hone_issue_actions_newest on public.hone_issue_actions (acted_at desc, id);

create function public.hone_issue_actions_stay() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'hone_issue_action_is_final' using errcode = '23514';
end $$;
create trigger hone_issue_actions_stay before update or delete on public.hone_issue_actions
  for each row execute function public.hone_issue_actions_stay();

alter table public.hone_issue_actions enable row level security;
revoke all on public.hone_issue_actions from public, anon, authenticated, service_role;
grant select on public.hone_issue_actions to service_role;

create function public.resolve_hone_issue(p_cause text, p_alerts uuid[], p_note text, p_actor uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  closed uuid[];
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if length(btrim(coalesce(p_note, ''))) not between 1 and 500 then raise exception using errcode = '22023', message = 'note_required'; end if;
  if coalesce(cardinality(p_alerts), 0) not between 1 and 1000 then raise exception using errcode = '22023', message = 'alerts_required'; end if;
  perform 1 from public.ops_alerts a where a.id = any (p_alerts) order by a.id for update;
  with done as (
    update public.ops_alerts a set resolved_at = now(), resolution_note = btrim(p_note) where a.id = any (p_alerts) and a.resolved_at is null returning a.id
  )
  select array_agg(done.id order by done.id) into closed from done;
  if closed is null then return jsonb_build_object('status', 'changed'); end if;
  insert into public.hone_issue_actions (cause, action, note, alert_ids, acted_by, acted_by_email)
  values (p_cause, 'resolved', btrim(p_note), closed, p_actor, p_actor_email);
  perform public.hone_commercial_audit(p_actor, p_actor_email, null, 'issue', p_cause, 'issue_resolved', jsonb_build_object('alerts', cardinality(closed)));
  return jsonb_build_object('status', 'resolved', 'alerts', cardinality(closed));
end $$;

create function public.reopen_hone_issue(p_action uuid, p_note text, p_actor uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  before public.hone_issue_actions;
  alert uuid;
  opened uuid[] := '{}';
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if length(btrim(coalesce(p_note, ''))) not between 1 and 500 then raise exception using errcode = '22023', message = 'note_required'; end if;
  select * into before from public.hone_issue_actions a where a.id = p_action and a.action = 'resolved' for update;
  if not found or exists (select 1 from public.hone_issue_actions a where a.reopens = p_action) then return jsonb_build_object('status', 'changed'); end if;
  foreach alert in array before.alert_ids loop
    begin
      update public.ops_alerts a set resolved_at = null, resolution_note = null where a.id = alert and a.resolved_at = before.acted_at;
      if found then opened := opened || alert; end if;
    exception when unique_violation then
      -- A newer open alert already stands for this one.
      null;
    end;
  end loop;
  if cardinality(opened) = 0 then return jsonb_build_object('status', 'changed'); end if;
  insert into public.hone_issue_actions (cause, action, note, alert_ids, reopens, acted_by, acted_by_email)
  values (before.cause, 'reopened', btrim(p_note), opened, before.id, p_actor, p_actor_email);
  perform public.hone_commercial_audit(p_actor, p_actor_email, null, 'issue', before.cause, 'issue_reopened', jsonb_build_object('alerts', cardinality(opened)));
  return jsonb_build_object('status', 'reopened', 'alerts', cardinality(opened));
end $$;

revoke all on function public.hone_issue_actions_stay() from public, anon, authenticated, service_role;
revoke all on function public.resolve_hone_issue(text, uuid[], text, uuid, text) from public, anon, authenticated;
revoke all on function public.reopen_hone_issue(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.resolve_hone_issue(text, uuid[], text, uuid, text) to service_role;
grant execute on function public.reopen_hone_issue(uuid, text, uuid, text) to service_role;
commit;
