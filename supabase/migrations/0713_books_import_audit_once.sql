-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)
-- Replays can reach the final audit write in different processes. Keep the
-- append-only history intact, including any duplicates written before rollout.
begin;
set local lock_timeout = '5s';

create index practice_import_audit_lookup on public.practice_finance_audit (studio_id, entity_id)
  where entity = 'import_batch' and action = 'import';

create function books_internal.audit_import_once() returns trigger
language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('books-import:' || new.studio_id::text || ':' || new.entity_id::text, 0));
  if exists (
    select 1 from public.practice_finance_audit a
    where a.studio_id = new.studio_id and a.entity_id = new.entity_id
      and a.entity = 'import_batch' and a.action = 'import'
  ) then return null; end if;
  return new;
end;
$$;
revoke all on function books_internal.audit_import_once() from public, anon, authenticated, service_role;
create trigger practice_import_audit_once before insert on public.practice_finance_audit
  for each row when (new.entity = 'import_batch' and new.action = 'import' and new.entity_id is not null)
  execute function books_internal.audit_import_once();

commit;
