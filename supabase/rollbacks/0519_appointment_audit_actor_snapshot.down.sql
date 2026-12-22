-- Rollback for 0519_appointment_audit_actor_snapshot.sql (HON-306).
-- Restores the 0220 trigger function and authenticated's table-level SELECT,
-- drops the name reader and both snapshot columns. Snapshots written after
-- 0519 was applied are lost; no other row or column changes.
begin;

set local lock_timeout = '5s';

drop function if exists public.appointment_audit_actor_names(uuid, uuid[]);

create or replace function public.appointment_audit_derive_trusted_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_studio_id uuid;
begin
  -- 1. Tenancy: always derived from the parent when there is one.
  if new.appointment_id is not null then
    select a.studio_id into v_studio_id
      from public.appointments a
     where a.id = new.appointment_id;

    if v_studio_id is null then
      raise exception
        'appointment_audit: appointment % does not exist; cannot derive studio_id.',
        new.appointment_id
        using errcode = 'foreign_key_violation';
    end if;

    new.studio_id := v_studio_id;
  end if;

  if new.studio_id is null then
    raise exception
      'appointment_audit: studio_id could not be derived and none was supplied.'
      using errcode = 'not_null_violation';
  end if;

  -- 2. Time: ALWAYS the database clock.
  new.created_at := now();

  -- 3. Practitioner correlation (0174, unchanged).
  if new.actor_type = 'practitioner'
     and new.actor_id is not null
     and exists (
       select 1 from public.practitioners pr
        where pr.id = new.actor_id
          and pr.studio_id = new.studio_id
     )
  then
    new.actor_practitioner_id := new.actor_id;
  else
    new.actor_practitioner_id := null;
  end if;

  -- 4. Receptionist correlation (0220): the same rule against
  --    studio_receptionists. Overwrites any caller-supplied value.
  if new.actor_type = 'receptionist'
     and new.actor_id is not null
     and exists (
       select 1 from public.studio_receptionists sr
        where sr.id = new.actor_id
          and sr.studio_id = new.studio_id
     )
  then
    new.actor_receptionist_id := new.actor_id;
  else
    new.actor_receptionist_id := null;
  end if;

  return new;
end;
$$;

revoke all on function public.appointment_audit_derive_trusted_fields() from public, anon, authenticated, service_role;

revoke select on table public.appointment_audit from authenticated;
grant select on table public.appointment_audit to authenticated;

alter table public.appointment_audit
  drop constraint if exists appointment_audit_actor_role_ck;
alter table public.appointment_audit
  drop column if exists actor_display_name,
  drop column if exists actor_role;

commit;
