-- Rollback for 0567: restores assert_session_writable exactly as 0166 defined it and soft_delete_session exactly as 0167
-- defined it. Writes to a deleted visit are then accepted again.
begin;
set local lock_timeout = '5s';

create or replace function public.assert_session_writable(
  p_session_id uuid,
  p_client_id  uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_client_id uuid;
begin
  if auth.uid() is null then
    raise exception 'An authenticated practitioner is required.'
      using errcode = 'check_violation';
  end if;

  select s.studio_id, s.client_id
    into v_studio_id, v_client_id
    from public.sessions s
   where s.id = p_session_id
     and exists (
       select 1
         from public.practitioners p
        where p.studio_id = s.studio_id
          and p.user_id = auth.uid()
          and p.active = true
     );

  if v_studio_id is null then
    -- Covers: no such session, a session in another studio, and a caller who
    -- is not an active practitioner of it. Deliberately one message.
    raise exception 'Session not found or not writable by this practitioner.'
      using errcode = 'check_violation';
  end if;

  if p_client_id is null or p_client_id is distinct from v_client_id then
    raise exception 'Session does not belong to that client.'
      using errcode = 'check_violation';
  end if;

  return v_studio_id;
end;
$$;

create or replace function public.soft_delete_session(
  p_session_id uuid,
  p_client_id  uuid,
  p_reason     text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id    uuid;
  v_practitioner uuid;
  v_id           uuid;
begin
  if p_reason is null or length(btrim(p_reason)) < 10 then
    raise exception 'Reason must be at least 10 characters.' using errcode = 'check_violation';
  end if;

  v_studio_id := public.assert_session_writable(p_session_id, p_client_id);

  select p.id into v_practitioner
    from public.practitioners p
   where p.studio_id = v_studio_id
     and p.user_id = auth.uid()
     and p.active = true;

  if v_practitioner is null then
    raise exception 'Inactive practitioners cannot delete sessions.'
      using errcode = 'check_violation';
  end if;

  update public.sessions s
     set deleted_at    = now(),
         deleted_by    = v_practitioner,
         delete_reason = btrim(p_reason)
   where s.id = p_session_id
     and s.studio_id = v_studio_id
     and s.deleted_at is null
  returning s.id into v_id;

  if v_id is null then
    raise exception 'This session has already been removed.' using errcode = 'check_violation';
  end if;

  return v_id;
end;
$$;

commit;
