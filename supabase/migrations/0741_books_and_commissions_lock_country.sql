-- ORDER: apply this BEFORE the application change ships
-- 0741: Books and commission entries count as payment history when an owner sets the studio's country.
-- studio_payment_trace (0500) stops at any table with money that is not in its lists. The tables of Books (0570, 0598) and of
-- commissions came later and were never added, so on a database that has them every studio was refused: an owner could not
-- save a first country, and a change was refused for the wrong reason. Eleven tables join the list of money tables.
-- The stop for a table that is in no list stays. A studio with a row in one of the eleven keeps its country (payment_history).
-- One function body changes. Signature, owner, grants, search path and every other attribute stay, and no table or row changes.
-- It stops when the function is not the text of 0500.
-- Rollback: supabase/rollbacks/0741_books_and_commissions_lock_country.down.sql
-- Proved in tests/db/studio-payment-country-owner-0500.db.test.ts.
begin;
set local lock_timeout = '5s';

do $migration$
declare
  v_function constant regprocedure := to_regprocedure('public.studio_payment_trace(uuid)');
  v_before pg_catalog.pg_proc%rowtype;
  v_after pg_catalog.pg_proc%rowtype;
  v_old constant text := $old$
    'visit_bills', 'visit_external_payments'
  ];$old$;
  v_new constant text := $new$
    'visit_bills', 'visit_external_payments',
    'practice_expenses',
    'practice_recurring_expenses',
    'practice_external_income',
    'practice_budgets',
    'practice_finance_settings',
    'practice_stripe_records',
    'practice_stripe_reads',
    'commission_adjustments',
    'commission_payments',
    'commission_statement_lines',
    'commission_statements'
  ];$new$;
begin
  select * into v_before from pg_catalog.pg_proc where oid = v_function;
  if md5(v_before.prosrc) is distinct from 'e94a527ca88ae03ddfa7b97d320243a4' then
    raise exception '0741: studio_payment_trace is not the text this file expects to find' using errcode = '23514';
  end if;
  execute replace(pg_get_functiondef(v_function), v_old, v_new);
  select * into v_after from pg_catalog.pg_proc where oid = v_function;
  if md5(v_after.prosrc) is distinct from 'adaa4e424120de4587f8f71074e21cda'
     or to_jsonb(v_after) - 'prosrc' is distinct from to_jsonb(v_before) - 'prosrc' then
    raise exception '0741: studio_payment_trace did not become the reviewed text' using errcode = '23514';
  end if;
end;
$migration$;

commit;
