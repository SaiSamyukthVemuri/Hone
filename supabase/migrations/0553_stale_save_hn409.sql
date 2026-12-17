-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)
-- The new app maps both 40001 and HN409 to its "changed elsewhere" answer; the old app shows its generic save failure for HN409 and still saves nothing.
-- HON-308. PostgREST before v16 retries any RPC that fails with SQLSTATE 40001 with no limit, so a stale-save refusal raised as 40001 never returns and the
-- request hangs until it is cut off. These four commands refuse a stale client precondition (expected position, policy hash, revision) that fails the same
-- way on every retry. Each body is copied unchanged from its latest definition (0161, 0357, 0357, 0408) with only the stale raise's SQLSTATE changed from
-- 40001 to HN409, Hone's shared "changed elsewhere, refresh and retry" code (0506). Grants are restated exactly as before.
-- Not changed: 0216 receptionist_changed_concurrently (a read race; PostgREST's retry re-reads and succeeds) and 0238 (no caller; read committed only).
begin;
set local lock_timeout = '5s';

create or replace function public.reorder_studio_service(
  p_studio_id         uuid,
  p_service_id        uuid,
  p_move              text,             -- 'top' | 'up' | 'down' | 'bottom' | 'none'
  p_expected_position integer default null
)
returns uuid[]
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_ids      uuid[];
  v_idx      integer;
  v_target   integer;
  v_len      integer;
  v_moved    uuid;
begin
  if not public.is_studio_owner(p_studio_id) then
    raise exception 'not authorized for studio %', p_studio_id
      using errcode = '42501';
  end if;

  if p_move is null or p_move not in ('top', 'up', 'down', 'bottom', 'none') then
    raise exception 'p_move must be one of top, up, down, bottom, none'
      using errcode = '22023';
  end if;

  -- Lock the studio's visible services for the duration of the transaction so a
  -- concurrent reorder cannot interleave a read-modify-write. FOR UPDATE on the
  -- canonical set is enough: every writer of sort_order goes through here.
  perform 1
    from public.services
   where studio_id = p_studio_id
     and active
   for update;

  -- Canonical, TOTAL ordering. The trailing id term removes the last tie.
  select array_agg(id order by sort_order asc, name asc, id asc)
    into v_ids
    from public.services
   where studio_id = p_studio_id
     and active;

  if v_ids is null then
    return array[]::uuid[];
  end if;

  v_len := array_length(v_ids, 1);
  v_idx := array_position(v_ids, p_service_id);

  if v_idx is null then
    -- Hidden, deleted, or another studio's service. Not an error: the caller's
    -- view was stale. Normalize what we can see and report it.
    for i in 1 .. v_len loop
      update public.services
         set sort_order = i * 10,
             updated_at = now()
       where id = v_ids[i]
         and studio_id = p_studio_id
         and sort_order is distinct from i * 10;
    end loop;
    return v_ids;
  end if;

  -- Optimistic concurrency: the caller tells us where it BELIEVED the row was.
  if p_expected_position is not null and p_expected_position <> (v_idx - 1) then
    raise exception 'service order changed elsewhere; reload and try again'
      using errcode = 'HN409';
  end if;

  v_target := case p_move
                when 'top'    then 1
                when 'bottom' then v_len
                when 'up'     then greatest(1, v_idx - 1)
                when 'down'   then least(v_len, v_idx + 1)
                when 'none'   then v_idx   -- normalize only; do not move
              end;

  if v_target <> v_idx then
    v_moved := v_ids[v_idx];
    v_ids   := v_ids[1:v_idx-1] || v_ids[v_idx+1:v_len];
    v_ids   := v_ids[1:v_target-1] || array[v_moved] || v_ids[v_target:array_length(v_ids, 1)];
  end if;

  -- ONE normalization pass writes the final, unique, deterministic positions.
  -- `is distinct from` keeps it a no-op write for rows already correct.
  for i in 1 .. v_len loop
    update public.services
       set sort_order = i * 10,
           updated_at = now()
     where id = v_ids[i]
       and studio_id = p_studio_id
       and sort_order is distinct from i * 10;
  end loop;

  return v_ids;
end;
$$;

create or replace function public.save_cancellation_fee_rules(
  p_studio_id uuid, p_expected_revision bigint, p_notice_hours integer,
  p_notice_mode text, p_notice_value integer, p_same_day_mode text, p_same_day_value integer,
  p_presented_policy_hash text
) returns public.studio_cancellation_fee_rules
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_policy text; v_no_show text; v_hash text;
  v_old public.studio_cancellation_fee_rules; v_new public.studio_cancellation_fee_rules;
begin
  if auth.uid() is null or not public.is_studio_owner(p_studio_id) then raise exception 'Only the studio owner can change cancellation fees' using errcode = '42501'; end if;
  select cancellation_policy_text, no_show_policy_text into v_policy, v_no_show from public.studios where id = p_studio_id for update;
  if not found or nullif(btrim(v_policy), '') is null then raise exception 'Set a cancellation policy before configuring fees' using errcode = '23514'; end if;
  v_hash := encode(extensions.digest(coalesce(v_policy, '') || E'\n---\n' || coalesce(v_no_show, ''), 'sha256'), 'hex');
  if p_presented_policy_hash is distinct from v_hash then raise exception 'The policy changed. Refresh and review it again' using errcode = 'HN409'; end if;
  select * into v_old from public.studio_cancellation_fee_rules where studio_id = p_studio_id for update;
  if p_expected_revision is distinct from coalesce(v_old.revision, 0) then raise exception 'Fee settings changed. Refresh and try again' using errcode = 'HN409'; end if;
  insert into public.studio_cancellation_fee_rules (studio_id, revision, enabled, notice_hours, notice_mode, notice_value, same_day_mode, same_day_value, policy_snapshot_hash)
  values (p_studio_id, coalesce(v_old.revision, 0) + 1, false, p_notice_hours, p_notice_mode, p_notice_value, p_same_day_mode, p_same_day_value, v_hash)
  on conflict (studio_id) do update set revision = excluded.revision, enabled = false,
    notice_hours = excluded.notice_hours, notice_mode = excluded.notice_mode, notice_value = excluded.notice_value,
    same_day_mode = excluded.same_day_mode, same_day_value = excluded.same_day_value,
    policy_snapshot_hash = excluded.policy_snapshot_hash, updated_at = now()
  returning * into v_new;
  insert into public.studio_cancellation_fee_rule_changes (studio_id, changed_by, old_rule, new_rule)
    values (p_studio_id, auth.uid(), case when v_old.studio_id is null then null else to_jsonb(v_old) end, to_jsonb(v_new));
  return v_new;
end;
$$;

create or replace function public.set_cancellation_fee_rules_enabled(p_studio_id uuid, p_expected_revision bigint, p_enabled boolean)
returns public.studio_cancellation_fee_rules
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_policy text; v_no_show text; v_hash text;
  v_old public.studio_cancellation_fee_rules; v_new public.studio_cancellation_fee_rules;
begin
  if auth.uid() is null or not public.is_studio_owner(p_studio_id) then raise exception 'Only the studio owner can change cancellation fees' using errcode = '42501'; end if;
  select cancellation_policy_text, no_show_policy_text into v_policy, v_no_show from public.studios where id = p_studio_id for update;
  select * into v_old from public.studio_cancellation_fee_rules where studio_id = p_studio_id for update;
  if not found or p_expected_revision is distinct from v_old.revision then raise exception 'Fee settings changed. Refresh and try again' using errcode = 'HN409'; end if;
  v_hash := encode(extensions.digest(coalesce(v_policy, '') || E'\n---\n' || coalesce(v_no_show, ''), 'sha256'), 'hex');
  if p_enabled and (nullif(btrim(v_policy), '') is null or v_old.policy_snapshot_hash is distinct from v_hash) then
    raise exception 'The policy changed. Review and save the rules again' using errcode = '23514';
  end if;
  update public.studio_cancellation_fee_rules set enabled = p_enabled, revision = revision + 1, updated_at = now()
    where studio_id = p_studio_id returning * into v_new;
  insert into public.studio_cancellation_fee_rule_changes (studio_id, changed_by, old_rule, new_rule)
    values (p_studio_id, auth.uid(), to_jsonb(v_old), to_jsonb(v_new));
  return v_new;
end;
$$;

create or replace function public.edit_studio_portal_presentation(
  p_studio_id uuid, p_revision integer, p_operation text, p_draft jsonb default null
) returns integer
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  next_revision integer;
begin
  -- Lock the active membership against concurrent demotion or retirement until the write commits.
  perform 1 from public.practitioners p
    where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.role = 'owner' and p.active
    for share;
  if not found then raise exception 'Owner access required' using errcode = '42501'; end if;

  if p_operation is null or p_operation not in ('save', 'publish', 'classic')
     or p_revision is null or p_revision < 0 then
    raise exception 'Invalid portal change' using errcode = '22023';
  end if;
  if p_operation = 'save' or (p_operation = 'classic' and p_revision = 0) then
    if p_draft is null or jsonb_typeof(p_draft) <> 'object' or octet_length(p_draft::text) > 32768
       or (jsonb_typeof(p_draft->'ownerName') = 'string' and length(p_draft->>'ownerName') <= 80) is not true
       or (jsonb_typeof(p_draft->'welcomeHeading') = 'string' and length(p_draft->>'welcomeHeading') <= 120 and length(btrim(p_draft->>'welcomeHeading')) > 0) is not true
       or (jsonb_typeof(p_draft->'welcomeMessage') = 'string' and length(p_draft->>'welcomeMessage') <= 600) is not true
       or jsonb_typeof(p_draft->'sections') is distinct from 'array' then
      raise exception 'Invalid portal copy' using errcode = '22023';
    end if;
    if jsonb_array_length(p_draft->'sections') <> 6
       or (select count(distinct s->>'id') from jsonb_array_elements(p_draft->'sections') s) <> 6
       or exists (select 1 from jsonb_array_elements(p_draft->'sections') s where
         (s->>'id' in ('appointments','tasks','booking','care','records','payment') and
          jsonb_typeof(s->'visible') = 'boolean' and jsonb_typeof(s->'title') = 'string' and
          length(s->>'title') <= 120 and length(btrim(s->>'title')) > 0 and jsonb_typeof(s->'description') = 'string'
          and length(s->>'description') <= 600) is not true) then
      raise exception 'Invalid portal sections' using errcode = '22023';
    end if;
  elsif p_draft is not null then
    raise exception 'Unexpected draft' using errcode = '22023';
  end if;

  if p_revision = 0 and p_operation in ('save', 'classic') then
    insert into public.studio_portal_presentations(studio_id, revision, draft, classic)
      values (p_studio_id, 1, p_draft, p_operation = 'classic') on conflict (studio_id) do nothing
      returning revision into next_revision;
  else
    update public.studio_portal_presentations
       set draft = case when p_operation = 'save' then p_draft else draft end,
           published = case p_operation when 'publish' then draft when 'classic' then null else published end,
           classic = case p_operation when 'publish' then false when 'classic' then true else classic end,
           revision = revision + 1
     where studio_id = p_studio_id and revision = p_revision
     returning revision into next_revision;
  end if;
  if next_revision is null then
    raise exception 'The portal settings have changed' using errcode = 'HN409';
  end if;
  return next_revision;
end;
$$;

revoke all on function public.reorder_studio_service(uuid, uuid, text, integer) from public, anon;
grant execute on function public.reorder_studio_service(uuid, uuid, text, integer) to authenticated, service_role;
revoke execute on function public.save_cancellation_fee_rules(uuid, bigint, integer, text, integer, text, integer, text) from public, anon, authenticated, service_role;
revoke execute on function public.set_cancellation_fee_rules_enabled(uuid, bigint, boolean) from public, anon, authenticated, service_role;
grant execute on function public.save_cancellation_fee_rules(uuid, bigint, integer, text, integer, text, integer, text) to authenticated;
grant execute on function public.set_cancellation_fee_rules_enabled(uuid, bigint, boolean) to authenticated;
revoke all on function public.edit_studio_portal_presentation(uuid,integer,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.edit_studio_portal_presentation(uuid,integer,text,jsonb) to authenticated;
commit;
