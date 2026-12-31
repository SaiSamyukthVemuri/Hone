-- The way back of 0741: the text of 0500 for studio_payment_trace. Books and commission entries are in no list again, so on a database that has those tables every country save is refused.
-- No table or row changes.
begin;
set local lock_timeout = '5s';

do $migration$
declare
  v_function constant regprocedure := to_regprocedure('public.studio_payment_trace(uuid)');
  v_before pg_catalog.pg_proc%rowtype;
  v_after pg_catalog.pg_proc%rowtype;
  v_new constant text := $new$
    'visit_bills', 'visit_external_payments'
  ];$new$;
  v_old constant text := $old$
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
  ];$old$;
begin
  select * into v_before from pg_catalog.pg_proc where oid = v_function;
  if md5(v_before.prosrc) is distinct from 'adaa4e424120de4587f8f71074e21cda' then
    raise exception '0741 rollback: studio_payment_trace is not the text this file expects to find' using errcode = '23514';
  end if;
  execute replace(pg_get_functiondef(v_function), v_old, v_new);
  select * into v_after from pg_catalog.pg_proc where oid = v_function;
  if md5(v_after.prosrc) is distinct from 'e94a527ca88ae03ddfa7b97d320243a4'
     or to_jsonb(v_after) - 'prosrc' is distinct from to_jsonb(v_before) - 'prosrc' then
    raise exception '0741 rollback: studio_payment_trace did not return to the text of 0500' using errcode = '23514';
  end if;
end;
$migration$;

commit;
