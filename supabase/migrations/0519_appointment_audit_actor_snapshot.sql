-- ORDER: apply this BEFORE the application change ships
-- ---------------------------------------------------------------------------
-- 0519 — HON-306: keep the staff member's name and role on each appointment
-- audit row as they were when the row was written.
--
-- * Adds two nullable columns to public.appointment_audit: actor_display_name
--   and actor_role. The existing BEFORE INSERT trigger function
--   appointment_audit_derive_trusted_fields() fills them from the resolved
--   practitioner or receptionist row and overwrites any caller value. Client
--   and system rows get NULL in both. Commands are not rewritten.
-- * NO BACKFILL. Rows written before this migration keep NULL: past names and
--   roles are not known, and are never reconstructed from today's values.
-- * PRIVACY. Receptionist names are readable by the studio owner only
--   (studio_receptionists RLS, 0216). appointment_audit rows are readable by
--   every active member (0174 policy), so a stored name column would widen
--   that read. authenticated therefore loses table-level SELECT and gets
--   column SELECT on every pre-existing column plus actor_role, NOT on
--   actor_display_name. Names are read only through
--   appointment_audit_actor_names(), which returns a receptionist's stored
--   name to the owner only. The row policy is unchanged. anon and
--   service_role grants are unchanged.
-- * Rollback: supabase/rollbacks/0519_appointment_audit_actor_snapshot.down.sql
--   restores the 0220 trigger function and the table-level SELECT, drops the
--   reader function and both columns (the snapshots written since are lost).
-- ---------------------------------------------------------------------------

begin;

set local lock_timeout = '5s';

alter table public.appointment_audit
  add column if not exists actor_display_name text,
  add column if not exists actor_role         text;

alter table public.appointment_audit
  drop constraint if exists appointment_audit_actor_role_ck;
alter table public.appointment_audit
  add constraint appointment_audit_actor_role_ck
  check (actor_role is null or actor_role in ('owner', 'practitioner', 'receptionist'));

comment on column public.appointment_audit.actor_display_name is
  '0519 (HON-306). The acting staff member''s display name when the row was written, derived by appointment_audit_derive_trusted_fields(); never accepted from the caller. NULL for client and system actors and for every row written before 0519. Not readable by authenticated directly: read through appointment_audit_actor_names(), which shows a receptionist''s name to the owner only.';
comment on column public.appointment_audit.actor_role is
  '0519 (HON-306). The acting staff member''s role (owner, practitioner or receptionist) when the row was written, derived by appointment_audit_derive_trusted_fields(). NULL for client and system actors and for every row written before 0519.';

create or replace function public.appointment_audit_derive_trusted_fields()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_name      text;
  v_role      text;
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

  -- 3. Practitioner correlation (0174, unchanged) plus the 0519 snapshot.
  new.actor_practitioner_id := null;
  new.actor_receptionist_id := null;
  new.actor_display_name := null;
  new.actor_role := null;

  if new.actor_type = 'practitioner' and new.actor_id is not null then
    select pr.display_name, pr.role into v_name, v_role
      from public.practitioners pr
     where pr.id = new.actor_id
       and pr.studio_id = new.studio_id;
    if found then
      new.actor_practitioner_id := new.actor_id;
      new.actor_display_name := nullif(btrim(v_name), '');
      new.actor_role := case when v_role = 'owner' then 'owner' else 'practitioner' end;
    end if;
  end if;

  -- 4. Receptionist correlation (0220) plus the 0519 snapshot.
  if new.actor_type = 'receptionist' and new.actor_id is not null then
    select sr.display_name into v_name
      from public.studio_receptionists sr
     where sr.id = new.actor_id
       and sr.studio_id = new.studio_id;
    if found then
      new.actor_receptionist_id := new.actor_id;
      new.actor_display_name := nullif(btrim(v_name), '');
      new.actor_role := 'receptionist';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.appointment_audit_derive_trusted_fields() from public, anon, authenticated, service_role;

-- Column-level read: everything authenticated could read before, plus
-- actor_role, and not actor_display_name.
revoke select on table public.appointment_audit from authenticated;
grant select (
  id, appointment_id, actor_type, actor_id, action, details, created_at,
  studio_id, actor_practitioner_id, actor_receptionist_id, actor_role
) on table public.appointment_audit to authenticated;

create or replace function public.appointment_audit_actor_names(
  p_studio_id       uuid,
  p_appointment_ids uuid[]
)
returns table(audit_id uuid, actor_display_name text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_owner boolean;
begin
  if p_studio_id is null or p_appointment_ids is null
     or coalesce(array_length(p_appointment_ids, 1), 0) = 0 then
    return;
  end if;
  if array_length(p_appointment_ids, 1) > 500 then
    raise exception 'appointment_audit_actor_names: at most 500 appointments per call'
      using errcode = '22023';
  end if;
  if not public.is_studio_member(p_studio_id) then
    return;
  end if;
  v_owner := public.is_studio_owner(p_studio_id);

  return query
    select aa.id, aa.actor_display_name
      from public.appointment_audit aa
     where aa.studio_id = p_studio_id
       and aa.appointment_id = any (p_appointment_ids)
       and aa.actor_display_name is not null
       and (aa.actor_type = 'practitioner'
            or (aa.actor_type = 'receptionist' and v_owner));
end;
$$;

comment on function public.appointment_audit_actor_names(uuid, uuid[]) is
  '0519 (HON-306). Stored actor names for the audit rows of the given appointments in one studio, for an active member of that studio. A receptionist''s name is returned to the studio owner only, matching studio_receptionists RLS. At most 500 appointment ids per call.';

revoke execute on function public.appointment_audit_actor_names(uuid, uuid[]) from public;
revoke execute on function public.appointment_audit_actor_names(uuid, uuid[]) from anon;
revoke execute on function public.appointment_audit_actor_names(uuid, uuid[]) from service_role;
grant execute on function public.appointment_audit_actor_names(uuid, uuid[]) to authenticated;

commit;
