-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)
-- 0567: a deleted visit takes no write.
--
-- assert_session_writable (0166) is the shared gate of the session write commands: a pass, a new or edited area, an
-- area delete, the next-visit note, the performer, the start time, the price, the treatment plan and the machine setup
-- commands. It checked the caller, the studio and the client but not deleted_at, so a tab left open on a visit that was
-- deleted elsewhere could still write to it. The gate now treats a deleted visit as not found, with the same single
-- message it gives for every other refusal.
--
-- There is deliberately NO record_status check. Legacy finalized and void records keep price and treatment plan
-- editable (0119 decision 13); their clinical columns stay frozen by guard_finalized_clinical_write, unchanged.
--
-- soft_delete_session (0167) calls the gate first, so a retried delete would now get "not found" instead of
-- "This session has already been removed." It now answers "already removed" itself, but only when the caller is an
-- active practitioner of that visit's studio and names its client: nobody else learns that the visit existed.
--
-- Both functions keep their signatures, so CREATE OR REPLACE keeps their grants: the gate stays callable by no API role
-- and soft_delete_session stays authenticated-only.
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
     and s.deleted_at is null
     and exists (
       select 1
         from public.practitioners p
        where p.studio_id = s.studio_id
          and p.user_id = auth.uid()
          and p.active = true
     );

  if v_studio_id is null then
    -- Covers: no such session, a deleted session, a session in another studio,
    -- and a caller who is not an active practitioner of it. Deliberately one message.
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

  -- A retried delete still answers "already removed", but only to a caller who could have deleted it.
  if auth.uid() is not null and exists (
    select 1
      from public.sessions s
     where s.id = p_session_id
       and s.client_id = p_client_id
       and s.deleted_at is not null
       and exists (
         select 1
           from public.practitioners p
          where p.studio_id = s.studio_id
            and p.user_id = auth.uid()
            and p.active = true
       )
  ) then
    raise exception 'This session has already been removed.' using errcode = 'check_violation';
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
