-- ===========================================================================
-- 0563 (HON-48 A1, rebuilt from the never-applied 0418 of #1961): replace a service's practitioner eligibility set atomically
-- ===========================================================================
--
-- The owner's "who offers this service" save (app/(app)/settings/services/practitioner-actions.ts) first called 0150's
-- per-practitioner set_service_practitioner_eligibility_locked once per practitioner. Each call holds the studio lock only
-- for itself, so two concurrent saves ({owner, A} and {owner, B}) could interleave into a set neither submitted, and both
-- report success (Codex P2 on #1961). This command replaces the WHOLE set in one transaction under the same lock order.
--
-- Rules, all checked under the lock before any write:
--   * active owner actor, via 0150's lock_studio_and_assert_owner (studios row FOR UPDATE, then the capacity advisory
--     lock), so concurrent saves serialize and the later one wins with exactly its own set;
--   * the service is this studio's ('invalid_service');
--   * at least one practitioner ('empty_selection');
--   * every id is an ACTIVE practitioner of this studio ('invalid_practitioner');
--   * every ACTIVE practitioner was on the page the owner saved from ('team_changed'): someone reactivated after the page
--     loaded, even between the action's read and this lock, is never removed by an owner who was not shown them. A missing
--     list refuses too;
--   * every active OWNER is kept ('owner_required'): with the client practitioner choice off, public booking
--     (create_public_appointment, last redefined in 0416) still assigns the single active owner and refuses a service
--     that owner is not eligible for.
-- Writes: insert the chosen rows (idempotent), then delete this service's rows for ACTIVE practitioners not chosen. An
-- inactive practitioner's existing row is left as it is, as the per-row writer and the 0134 guard already treat it.
-- ORDER: apply this BEFORE the application change ships
-- Additive: one new SECURITY DEFINER function, no table, policy or trigger change. 0150's writer is unchanged.
-- Privileges: revoked from public, anon, authenticated AND service_role by name, then granted to service_role only
-- (CLAUDE.md §5: Supabase's default privileges grant EXECUTE to all three at create time).

begin;
set local lock_timeout = '5s';

create or replace function public.set_service_practitioners_locked(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_service_id            uuid,
  p_practitioner_ids      uuid[],
  p_shown_practitioner_ids uuid[]
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_gate text;
  v_ids  uuid[];
begin
  v_gate := public.lock_studio_and_assert_owner(p_studio_id, p_actor_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;

  if not exists (
    select 1 from public.services sv where sv.id = p_service_id and sv.studio_id = p_studio_id
  ) then
    return 'invalid_service';
  end if;

  select coalesce(array_agg(distinct x), '{}'::uuid[]) into v_ids
    from unnest(coalesce(p_practitioner_ids, '{}'::uuid[])) as x
   where x is not null;
  if cardinality(v_ids) = 0 then
    return 'empty_selection';
  end if;

  if exists (
    select 1 from unnest(v_ids) as x
     where not exists (
       select 1 from public.practitioners pr
        where pr.id = x and pr.studio_id = p_studio_id and pr.active = true
     )
  ) then
    return 'invalid_practitioner';
  end if;

  if exists (
    select 1 from public.practitioners pr
     where pr.studio_id = p_studio_id and pr.active = true
       and not (pr.id = any (coalesce(p_shown_practitioner_ids, '{}'::uuid[])))
  ) then
    return 'team_changed';
  end if;

  if exists (
    select 1 from public.practitioners pr
     where pr.studio_id = p_studio_id and pr.active = true and pr.role = 'owner'
       and not (pr.id = any (v_ids))
  ) then
    return 'owner_required';
  end if;

  insert into public.service_practitioners (studio_id, service_id, practitioner_id)
  select p_studio_id, p_service_id, x from unnest(v_ids) as x
  on conflict on constraint service_practitioners_unique do nothing;

  delete from public.service_practitioners sp
   where sp.service_id = p_service_id
     and sp.studio_id = p_studio_id
     and not (sp.practitioner_id = any (v_ids))
     and exists (
       select 1 from public.practitioners pr
        where pr.id = sp.practitioner_id and pr.studio_id = p_studio_id and pr.active = true
     );

  return 'ok';
end;
$$;

revoke execute on function public.set_service_practitioners_locked(uuid, uuid, uuid, uuid[], uuid[]) from public;
revoke execute on function public.set_service_practitioners_locked(uuid, uuid, uuid, uuid[], uuid[]) from anon;
revoke execute on function public.set_service_practitioners_locked(uuid, uuid, uuid, uuid[], uuid[]) from authenticated;
revoke execute on function public.set_service_practitioners_locked(uuid, uuid, uuid, uuid[], uuid[]) from service_role;
grant execute on function public.set_service_practitioners_locked(uuid, uuid, uuid, uuid[], uuid[]) to service_role;

commit;
