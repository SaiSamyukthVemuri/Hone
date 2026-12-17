-- ORDER: apply this BEFORE the application change ships
-- 0532 (PD-P7B-03). Refuse to archive a client who still has an upcoming
-- confirmed visit, and serialize that check with a concurrent booking.
-- The client row coordinates both writes. An archive UPDATE locks the row
-- before its BEFORE ROW trigger runs. A new, moved or reconfirmed upcoming
-- visit takes FOR SHARE on the same row and holds it through commit; the
-- foreign key's KEY SHARE lock alone does not conflict with a non-key
-- archived_at update. Booking first: the archive waits, then the trigger's
-- query takes a fresh READ COMMITTED snapshot, sees the visit and refuses.
-- Archive first: the booking waits and then proceeds as before; it is not
-- refused. No existing appointment, archive marker or reminder state changes.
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

create or replace function public.lock_client_for_upcoming_visit()
returns trigger
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
as $$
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
  perform 1
  from public.clients c
  where c.studio_id = new.studio_id and c.id = new.client_id
  for share;
  return new;
end;
$$;

revoke all on function public.guard_client_archive_upcoming_visits() from public, anon, authenticated, service_role;
revoke all on function public.lock_client_for_upcoming_visit() from public, anon, authenticated, service_role;

drop trigger if exists client_archive_requires_resolved_visits on public.clients;
create trigger client_archive_requires_resolved_visits
  before update of archived_at on public.clients
  for each row when (old.archived_at is null and new.archived_at is not null)
  execute function public.guard_client_archive_upcoming_visits();

drop trigger if exists upcoming_visit_locks_client on public.appointments;
create trigger upcoming_visit_locks_client
  before insert or update of studio_id, client_id, status, starts_at on public.appointments
  for each row execute function public.lock_client_for_upcoming_visit();

commit;
