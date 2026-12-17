-- ORDER: apply this BEFORE the application change ships
-- 0532 (PD-P7B-03). A client with an upcoming confirmed visit cannot be
-- archived, and an archived client cannot gain one: a new, moved or
-- reconfirmed upcoming visit needs the client reactivated first.
-- The client row coordinates both writes. An archive UPDATE locks the row
-- before its BEFORE ROW trigger runs. An upcoming-visit write takes FOR SHARE
-- on the same row and holds it through commit; the foreign key's KEY SHARE
-- lock alone does not conflict with a non-key archived_at update. Each
-- statement in these VOLATILE functions takes a fresh READ COMMITTED
-- snapshot after its lock wait, so whichever write commits first is seen:
-- booking first, the archive refuses (P7A01); archive first, the booking
-- refuses (P7A02). Existing appointments, archive markers and reminders are
-- not changed. Cancelling a visit and reactivating a client stay allowed.
begin;
set local lock_timeout = '5s';

create or replace function public.guard_client_archive_upcoming_visits()
returns trigger
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if exists (
    select 1
    from public.appointments a
    where a.studio_id = old.studio_id
      and a.client_id = old.id
      and a.status = 'confirmed'
      and a.starts_at > statement_timestamp()
  ) then
    raise sqlstate 'P7A01' using
      message = 'Resolve upcoming appointments before archiving the client';
  end if;
  return new;
end;
$$;

create or replace function public.guard_upcoming_visit_client_archive()
returns trigger
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_archived_at timestamptz;
begin
  if new.status <> 'confirmed' or new.starts_at <= statement_timestamp() then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if (new.studio_id, new.client_id, new.status, new.starts_at)
      is not distinct from (old.studio_id, old.client_id, old.status, old.starts_at) then
      return new;
    end if;
  end if;

  -- Missing and foreign clients are left to the existing composite foreign key.
  select c.archived_at into v_archived_at
  from public.clients c
  where c.studio_id = new.studio_id and c.id = new.client_id
  for share;
  if v_archived_at is not null then
    raise sqlstate 'P7A02' using
      message = 'Reactivate the client before booking an upcoming appointment';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_client_archive_upcoming_visits() from public, anon, authenticated, service_role;
revoke all on function public.guard_upcoming_visit_client_archive() from public, anon, authenticated, service_role;

drop trigger if exists client_archive_requires_resolved_visits on public.clients;
create trigger client_archive_requires_resolved_visits
  before update of archived_at on public.clients
  for each row when (old.archived_at is null and new.archived_at is not null)
  execute function public.guard_client_archive_upcoming_visits();

drop trigger if exists upcoming_visit_requires_active_client on public.appointments;
create trigger upcoming_visit_requires_active_client
  before insert or update of studio_id, client_id, status, starts_at on public.appointments
  for each row execute function public.guard_upcoming_visit_client_archive();

commit;
