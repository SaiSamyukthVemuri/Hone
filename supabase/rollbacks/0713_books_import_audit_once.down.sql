-- Preserve all recorded history. Older clients may append duplicates again.
begin;
set local lock_timeout = '5s';
drop trigger practice_import_audit_once on public.practice_finance_audit;
drop function books_internal.audit_import_once();
drop index public.practice_import_audit_lookup;
commit;
