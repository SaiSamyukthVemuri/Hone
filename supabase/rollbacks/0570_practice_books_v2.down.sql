-- Rollback for 0570_practice_books_v2.sql. Refuses to run while any studio has data in
-- the new tables or columns, so nothing is lost silently. To roll back with data, export it
-- first (accountant export plus a pg_dump of the listed tables), then set
-- hone.books_rollback_confirmed = 'yes' for the session.
begin;
set local lock_timeout = '5s';
do $$
begin
  if coalesce(current_setting('hone.books_rollback_confirmed', true), '') <> 'yes' and (
       exists (select 1 from public.practice_external_income) or exists (select 1 from public.practice_import_batches)
    or exists (select 1 from public.practice_expense_categories) or exists (select 1 from public.practice_budgets)
    or exists (select 1 from public.practice_finance_audit)
    or exists (select 1 from public.practice_recurring_expenses where first_receipt_id is not null)
    or exists (select 1 from public.practice_finance_settings)
    or exists (select 1 from public.practice_expense_receipts where discarded_at is not null)
    or exists (select 1 from public.practice_expenses where lines is not null or description is not null or receipt_reference is not null or original_currency is not null)) then
    raise exception 'practice_books_v2 rollback: data exists; export it and set hone.books_rollback_confirmed = yes' using errcode = 'check_violation';
  end if;
end;
$$;
do $$ begin if to_regclass('storage.objects') is not null then execute 'drop policy if exists practice_receipts_owner_delete on storage.objects'; end if; end; $$;
drop trigger if exists practice_check_first_receipt on public.practice_recurring_expenses;
drop function if exists books_internal.check_first_receipt();
alter table public.practice_recurring_expenses drop column first_receipt_id;
drop trigger if exists practice_check_receipt_discard on public.practice_expense_receipts;
drop trigger if exists practice_check_expense_links on public.practice_expenses;
drop trigger if exists practice_reverse_import on public.practice_import_batches;
drop function if exists books_internal.reverse_import(), books_internal.check_expense_links(), books_internal.check_receipt_discard();
drop policy if exists practice_expense_receipts_owner_update on public.practice_expense_receipts;
drop table if exists public.practice_finance_audit, public.practice_finance_settings, public.practice_budgets, public.practice_external_income cascade;
drop trigger if exists practice_expense_currency_guard_trg on public.practice_expenses;
drop trigger if exists practice_expenses_batch_open_trg on public.practice_expenses;
alter table public.practice_expenses drop constraint if exists practice_expenses_lines_sum, drop constraint if exists practice_expenses_batch_fk,
  drop constraint if exists practice_expenses_original_pair, drop constraint if exists practice_expenses_original_differs,
  drop column if exists original_currency, drop column if exists original_amount_cents,
  drop column if exists description, drop column if exists lines, drop column if exists import_batch_id, drop column if exists receipt_reference;
alter table public.practice_expense_receipts drop constraint if exists practice_expense_receipts_discard_pair, drop column if exists discarded_at, drop column if exists discarded_by;
drop table if exists public.practice_import_batches, public.practice_expense_categories cascade;
drop function if exists public.practice_category_record_change(), books_internal.practice_finance_actor_is_me(uuid, uuid), books_internal.practice_expense_lines_ok(jsonb, bigint, bigint), public.practice_external_income_guard(), public.practice_expense_categories_guard(), public.practice_finance_audit_append_only(), public.practice_expense_currency_guard(), public.practice_import_batch_open();
drop schema if exists books_internal;
commit;
