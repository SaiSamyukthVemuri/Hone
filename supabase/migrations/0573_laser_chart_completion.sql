-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.complete_session_chart(uuid)') is null then
    raise exception '0558 chart completion required';
  end if;
end;
$$;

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
  v_modality text;
  v_now timestamptz := clock_timestamp();
begin
  v_studio_id := public.assert_session_studio_for_actor(p_session_id);
  v_actor := public.session_actor_practitioner(v_studio_id);

  select s.chart_completed_at, s.deleted_at, s.modality into v_completed_at, v_deleted_at, v_modality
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
  if v_modality = 'laser' then
    if not exists (
      select 1 from public.laser_entries l
       where l.session_id = p_session_id
         and l.deleted_at is null
    ) then
      raise exception 'Save at least one treatment area before finishing the chart.' using errcode = 'check_violation';
    end if;
  elsif not exists (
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

commit;
