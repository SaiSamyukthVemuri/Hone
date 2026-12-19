-- Rollback for 0569_practice_expenses.sql (run 0570_practice_books_v2.down.sql first).
-- Refuses while expenses or receipts exist unless hone.books_rollback_confirmed = 'yes'.
-- Receipt files in the practice-receipts bucket are not deleted here; OPS empties the bucket
-- with the storage API after exporting, then removes it.
begin;
set local lock_timeout = '5s';
do $$
begin
  if to_regclass('public.practice_expense_categories') is not null then
    raise exception 'practice_expenses rollback: roll back practice_books_v2 first' using errcode = 'check_violation';
  end if;
  if coalesce(current_setting('hone.books_rollback_confirmed', true), '') <> 'yes'
     and (exists (select 1 from public.practice_expenses) or exists (select 1 from public.practice_expense_receipts)
       or exists (select 1 from public.practice_recurring_expenses)
       or exists (select 1 from public.practice_expense_events)) then
    raise exception 'practice_expenses rollback: data exists; export it and set hone.books_rollback_confirmed = yes' using errcode = 'check_violation';
  end if;
end;
$$;
do $$ begin if to_regclass('storage.objects') is not null then
  execute 'drop policy if exists practice_receipts_owner_read on storage.objects';
  execute 'drop policy if exists practice_receipts_owner_write on storage.objects';
end if; end; $$;
drop table if exists public.practice_expense_events, public.practice_expenses, public.practice_recurring_expenses, public.practice_expense_receipts cascade;
drop function if exists public.practice_expenses_guard(), public.practice_expense_events_append_only();
commit;
