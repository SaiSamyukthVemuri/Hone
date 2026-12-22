-- ORDER: apply this BEFORE the application change ships
-- 0547: two people editing the same visit never silently overwrite each other.
--
-- Each single-field setter on a visit gains a second form that takes the value
-- the editor started from. When that value no longer matches the row, the save
-- is refused with SQLSTATE HN409 ("changed elsewhere") and nothing is written,
-- so the other person's value is kept and the editor's text stays in the form.
-- HN409 is Hone's shared stale-save code (also 0506). It is never 40001, which
-- PostgREST before v16 retries without end.
--
--   set_next_session_note(session, client, note, expected_note)
--   set_session_performer(session, client, performer, expected_performer)
--   edit_session_started_at(session, client, started_at, expected_started_at)
--   set_session_treatment_plan(session, client, plan, expected_plan)
--   set_treatment_image_note(image, client, note, expected_note)
--
-- Each compares with IS DISTINCT FROM under a row lock, so a null starting
-- value matches only a null current value. The bodies are otherwise the 0167
-- and 0178 bodies.
--
-- The three-argument forms stay for one release so the running application
-- keeps working between this apply and its deploy; a later migration drops
-- them once the application that calls the new forms is live.
-- Grants: the new forms are revoked from public, anon and service_role and
-- granted to authenticated, the same as the forms they replace.
-- Rollback: supabase/rollbacks/0547_chart_write_preconditions.down.sql drops
-- the new forms only; no data is changed by either direction.
begin;
set local lock_timeout = '5s';

create function public.set_next_session_note(
  p_session_id    uuid,
  p_client_id     uuid,
  p_note          text,
  p_expected_note text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_current   text;
begin
  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);

  select s.next_session_note into v_current
    from public.sessions s
   where s.id = p_session_id
     and s.studio_id = v_studio_id
     for update;
  if v_current is distinct from p_expected_note then
    raise exception 'changed_elsewhere: the next-visit note was changed by someone else'
      using errcode = 'HN409';
  end if;

  update public.sessions s
     set next_session_note = p_note
   where s.id = p_session_id
     and s.studio_id = v_studio_id;
end;
$$;

create function public.set_session_performer(
  p_session_id            uuid,
  p_client_id             uuid,
  p_performer_id          uuid,
  p_expected_performer_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_current   uuid;
begin
  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);

  if p_performer_id is not null then
    perform 1 from public.practitioners p
      where p.id = p_performer_id and p.studio_id = v_studio_id;
    if not found then
      raise exception 'Practitioner not found in this studio.' using errcode = 'check_violation';
    end if;
  end if;

  select s.performed_by_practitioner_id into v_current
    from public.sessions s
   where s.id = p_session_id
     and s.studio_id = v_studio_id
     for update;
  if v_current is distinct from p_expected_performer_id then
    raise exception 'changed_elsewhere: who performed this visit was changed by someone else'
      using errcode = 'HN409';
  end if;

  update public.sessions s
     set performed_by_practitioner_id = p_performer_id
   where s.id = p_session_id
     and s.studio_id = v_studio_id;
end;
$$;

create function public.edit_session_started_at(
  p_session_id          uuid,
  p_client_id           uuid,
  p_started_at          timestamptz,
  p_expected_started_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id    uuid;
  v_practitioner uuid;
  v_old          timestamptz;
  v_ended        timestamptz;
begin
  if p_started_at is null then
    raise exception 'A session start time is required.' using errcode = 'check_violation';
  end if;

  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);
  v_practitioner := public.session_actor_practitioner(v_studio_id);

  select s.started_at, s.ended_at into v_old, v_ended
    from public.sessions s
   where s.id = p_session_id
     and s.studio_id = v_studio_id
     for update;

  if not found then
    raise exception 'Session not found.' using errcode = 'check_violation';
  end if;

  if v_old is distinct from p_expected_started_at then
    raise exception 'changed_elsewhere: the visit start time was changed by someone else'
      using errcode = 'HN409';
  end if;

  if v_ended is not null and p_started_at > v_ended then
    raise exception 'Session start cannot be after the session end time.'
      using errcode = 'check_violation';
  end if;

  if v_old = p_started_at then
    return false;
  end if;

  update public.sessions s
     set started_at = p_started_at
   where s.id = p_session_id
     and s.studio_id = v_studio_id;

  insert into public.session_audit (
    session_id, edited_by_practitioner_id, field, old_value, new_value
  ) values (
    p_session_id, v_practitioner, 'started_at', v_old::text, p_started_at::text
  );

  return true;
end;
$$;

create function public.set_session_treatment_plan(
  p_session_id       uuid,
  p_client_id        uuid,
  p_plan_id          uuid,
  p_expected_plan_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_status    text;
  v_plan_cli  uuid;
  v_current   uuid;
begin
  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);

  if p_plan_id is not null then
    select tp.status, tp.client_id into v_status, v_plan_cli
      from public.treatment_plans tp
     where tp.id = p_plan_id
       and tp.studio_id = v_studio_id;

    if v_status is null then
      raise exception 'Plan not found.' using errcode = 'check_violation';
    end if;
    if v_status <> 'active' then
      raise exception 'Cannot attach to a closed plan.' using errcode = 'check_violation';
    end if;
    if v_plan_cli <> p_client_id then
      raise exception 'Plan does not belong to this client.' using errcode = 'check_violation';
    end if;
  end if;

  select s.treatment_plan_id into v_current
    from public.sessions s
   where s.id = p_session_id
     and s.studio_id = v_studio_id
     and s.client_id = p_client_id
     for update;
  if v_current is distinct from p_expected_plan_id then
    raise exception 'changed_elsewhere: the treatment plan on this visit was changed by someone else'
      using errcode = 'HN409';
  end if;

  update public.sessions s
     set treatment_plan_id = p_plan_id
   where s.id = p_session_id
     and s.studio_id = v_studio_id
     and s.client_id = p_client_id;
end;
$$;

create function public.set_treatment_image_note(
  p_image_id      uuid,
  p_client_id     uuid,
  p_note          text,
  p_expected_note text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio  uuid;
  v_pract   uuid;
  v_note    text;
  v_current text;
  v_id      uuid;
begin
  v_note := nullif(btrim(coalesce(p_note, '')), '');

  if v_note is not null and length(v_note) > 1000 then
    raise exception 'Note is too long.' using errcode = 'check_violation';
  end if;

  select t.studio_id into v_studio
    from public.treatment_images t
   where t.id = p_image_id
     and t.client_id = p_client_id
     and t.deleted_at is null;
  if v_studio is null then
    return null;
  end if;

  select a.practitioner_id into v_pract
    from public.treatment_image_actor(v_studio) a;
  if v_pract is null then
    return null;
  end if;

  select t.practitioner_note into v_current
    from public.treatment_images t
   where t.id = p_image_id
     and t.studio_id = v_studio
     and t.client_id = p_client_id
     and t.deleted_at is null
     for update;
  if v_current is distinct from nullif(btrim(coalesce(p_expected_note, '')), '') then
    raise exception 'changed_elsewhere: the photo note was changed by someone else'
      using errcode = 'HN409';
  end if;

  update public.treatment_images t
     set practitioner_note = v_note
   where t.id = p_image_id
     and t.studio_id = v_studio
     and t.client_id = p_client_id
     and t.deleted_at is null
  returning t.id into v_id;

  return v_id;
end;
$$;

revoke execute on function public.set_next_session_note(uuid, uuid, text, text) from public;
revoke execute on function public.set_next_session_note(uuid, uuid, text, text) from anon;
revoke execute on function public.set_next_session_note(uuid, uuid, text, text) from service_role;
grant execute on function public.set_next_session_note(uuid, uuid, text, text) to authenticated;

revoke execute on function public.set_session_performer(uuid, uuid, uuid, uuid) from public;
revoke execute on function public.set_session_performer(uuid, uuid, uuid, uuid) from anon;
revoke execute on function public.set_session_performer(uuid, uuid, uuid, uuid) from service_role;
grant execute on function public.set_session_performer(uuid, uuid, uuid, uuid) to authenticated;

revoke execute on function public.edit_session_started_at(uuid, uuid, timestamptz, timestamptz) from public;
revoke execute on function public.edit_session_started_at(uuid, uuid, timestamptz, timestamptz) from anon;
revoke execute on function public.edit_session_started_at(uuid, uuid, timestamptz, timestamptz) from service_role;
grant execute on function public.edit_session_started_at(uuid, uuid, timestamptz, timestamptz) to authenticated;

revoke execute on function public.set_session_treatment_plan(uuid, uuid, uuid, uuid) from public;
revoke execute on function public.set_session_treatment_plan(uuid, uuid, uuid, uuid) from anon;
revoke execute on function public.set_session_treatment_plan(uuid, uuid, uuid, uuid) from service_role;
grant execute on function public.set_session_treatment_plan(uuid, uuid, uuid, uuid) to authenticated;

revoke execute on function public.set_treatment_image_note(uuid, uuid, text, text) from public;
revoke execute on function public.set_treatment_image_note(uuid, uuid, text, text) from anon;
revoke execute on function public.set_treatment_image_note(uuid, uuid, text, text) from service_role;
grant execute on function public.set_treatment_image_note(uuid, uuid, text, text) to authenticated;

commit;
