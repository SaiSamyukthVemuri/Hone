-- ORDER: apply this BEFORE the application change ships. HELD: not approved for any hosted apply (HON-129, Sam's separate review).
-- The application also tolerates its absence (no unit default; it falls back to the 0435 model default, then the sole machine).
-- One owner-designated default PHYSICAL machine per studio, independent of the machine_switches rollout. It is only ever
-- a live, registered unit of that studio. Retiring the unit clears it in the same transaction. The 0435 model default and
-- every practitioner's own default (0223) are not read or written here.
begin;
set local lock_timeout = '5s';

-- The default's foreign key needs (studio, unit) to be unique, so it can never name another studio's unit.
alter table public.studio_machines
  add constraint studio_machines_studio_id_uniq unique (studio_id, id);

create table public.studio_default_machine (
  studio_id         uuid primary key references public.studios (id) on delete cascade,
  studio_machine_id uuid not null,
  set_by            uuid,
  set_at            timestamptz not null default now(),
  constraint studio_default_machine_unit_fkey foreign key (studio_id, studio_machine_id)
    references public.studio_machines (studio_id, id) on delete cascade
);

alter table public.studio_default_machine enable row level security;
alter table public.studio_default_machine force row level security;
revoke all on public.studio_default_machine from public, anon, authenticated, service_role;

comment on table public.studio_default_machine is
  '0520. The studio''s default physical machine for a new treatment area. Written only by set_studio_default_machine and '
  'clear_studio_default_machine (owner of that studio), read only through get_studio_default_machine. No policy: no direct access.';

-- Retiring a unit clears it as the default. Every retire path updates retired_at on the unit row, which already holds
-- that row's lock, so the order is always the unit, then the default (the same order as the set command).
create or replace function public.studio_machines_clear_default_on_retire()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if old.retired_at is null and new.retired_at is not null then
    delete from public.studio_default_machine d where d.studio_id = new.studio_id and d.studio_machine_id = new.id;
  end if;
  return null;
end $$;
create trigger studio_machines_clear_default_on_retire after update of retired_at on public.studio_machines
  for each row execute function public.studio_machines_clear_default_on_retire();

-- Answers: 'changed' | 'unchanged' | 'not_found' (no such live, registered unit in a studio the caller owns: one answer
-- for every case, so it is no existence oracle).
create or replace function public.set_studio_default_machine(p_studio uuid, p_machine uuid)
returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_current uuid;
begin
  if v_uid is null or p_studio is null or p_machine is null
     or not exists (select 1 from public.practitioners pr
                     where pr.studio_id = p_studio and pr.user_id = v_uid and pr.active and pr.role = 'owner') then
    return 'not_found';
  end if;
  -- The unit row first, locked against a concurrent retirement, then the default row.
  perform 1 from public.studio_machines m
   where m.id = p_machine and m.studio_id = p_studio and m.retired_at is null and not m.is_unspecified
     for share;
  if not found then
    return 'not_found';
  end if;
  select d.studio_machine_id into v_current from public.studio_default_machine d where d.studio_id = p_studio for update;
  if v_current = p_machine then
    return 'unchanged';
  end if;
  insert into public.studio_default_machine (studio_id, studio_machine_id, set_by, set_at)
  values (p_studio, p_machine, v_uid, now())
  on conflict (studio_id) do update
    set studio_machine_id = excluded.studio_machine_id, set_by = excluded.set_by, set_at = excluded.set_at;
  return 'changed';
end $$;

-- Answers: 'changed' | 'unchanged' | 'not_found'.
create or replace function public.clear_studio_default_machine(p_studio uuid)
returns text language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_removed integer;
begin
  if v_uid is null or p_studio is null
     or not exists (select 1 from public.practitioners pr
                     where pr.studio_id = p_studio and pr.user_id = v_uid and pr.active and pr.role = 'owner') then
    return 'not_found';
  end if;
  delete from public.studio_default_machine d where d.studio_id = p_studio;
  get diagnostics v_removed = row_count;
  return case when v_removed > 0 then 'changed' else 'unchanged' end;
end $$;

-- The caller's own studios only (an active owner or practitioner row). A retired unit is never returned, even for an
-- instant before the trigger's transaction commits.
create or replace function public.get_studio_default_machine()
returns table (studio_id uuid, studio_machine_id uuid)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select d.studio_id, d.studio_machine_id
    from public.studio_default_machine d
    join public.studio_machines m on m.id = d.studio_machine_id and m.studio_id = d.studio_id
   where m.retired_at is null and not m.is_unspecified
     and exists (select 1 from public.practitioners pr
                  where pr.studio_id = d.studio_id and pr.user_id = auth.uid() and pr.active and pr.role in ('owner', 'practitioner'))
$$;

revoke execute on function public.studio_machines_clear_default_on_retire() from public;
revoke execute on function public.studio_machines_clear_default_on_retire() from anon;
revoke execute on function public.studio_machines_clear_default_on_retire() from authenticated;
revoke execute on function public.studio_machines_clear_default_on_retire() from service_role;
revoke execute on function public.set_studio_default_machine(uuid, uuid) from public;
revoke execute on function public.set_studio_default_machine(uuid, uuid) from anon;
revoke execute on function public.set_studio_default_machine(uuid, uuid) from service_role;
grant execute on function public.set_studio_default_machine(uuid, uuid) to authenticated;
revoke execute on function public.clear_studio_default_machine(uuid) from public;
revoke execute on function public.clear_studio_default_machine(uuid) from anon;
revoke execute on function public.clear_studio_default_machine(uuid) from service_role;
grant execute on function public.clear_studio_default_machine(uuid) to authenticated;
revoke execute on function public.get_studio_default_machine() from public;
revoke execute on function public.get_studio_default_machine() from anon;
revoke execute on function public.get_studio_default_machine() from service_role;
grant execute on function public.get_studio_default_machine() to authenticated;

commit;
