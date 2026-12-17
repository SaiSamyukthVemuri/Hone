-- Rollback of 0504. Restores the 0141 constant bodies of current_terms_version() and current_privacy_version() (same
-- grants) and drops the register, the ledger and their functions.
-- Dropping the ledger destroys acceptance evidence, so this refuses while the ledger holds any acceptance recorded
-- after 0504 or a version beyond the 2026-05-22 seed is registered: preserve those rows first. The legacy columns that
-- record_legal_acceptance stamped stay as they are.
begin;
set local lock_timeout = '5s';

-- ROLLBACK GUARD BEGIN
-- The lock is held from before the check through the drops, so no acceptance can be recorded in between. Versions
-- first, then the ledger: the order in which record_legal_acceptance reads and writes them.
lock table public.legal_document_versions, public.legal_acceptances in access exclusive mode;

do $$
begin
  if exists (select 1 from public.legal_acceptances where context <> 'legacy_column') then
    raise exception '0504 rollback: the ledger holds acceptances recorded after 0504; preserve them first'
      using errcode = '55000';
  end if;
  if exists (select 1 from public.legal_document_versions where version <> '2026-05-22') then
    raise exception '0504 rollback: a version beyond the 2026-05-22 seed is registered; preserve it first'
      using errcode = '55000';
  end if;
end;
$$;
-- ROLLBACK GUARD END

drop function public.legal_reacceptance_required();
drop function public.record_legal_acceptance(uuid, uuid, uuid, text, text, text, text, text);

create or replace function public.current_terms_version()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select '2026-05-22'::text $$;

create or replace function public.current_privacy_version()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select '2026-05-22'::text $$;

drop table public.legal_acceptances;
drop table public.legal_document_versions;
drop function public.legal_record_immutable();

commit;
