-- Rollback for 0620_commission_tracking.sql (run 0621_commission_commands.down.sql first).
-- Refuses while a studio has agreements, statements or adjustments unless hone.commissions_rollback_confirmed = 'yes'.
begin;
set local lock_timeout = '5s';
do $$
declare v_keys text[];
begin
  if to_regprocedure('public.commission_source(uuid,boolean)') is not null then
    raise exception 'commission rollback: roll back 0621 first' using errcode = 'check_violation';
  end if;
  if coalesce(current_setting('hone.commissions_rollback_confirmed', true), '') <> 'yes'
     and (exists (select 1 from public.commission_agreements) or exists (select 1 from public.commission_statements)
       or exists (select 1 from public.commission_adjustments) or exists (select 1 from public.visit_contribution_sets)) then
    raise exception 'commission rollback: records exist; export them and set hone.commissions_rollback_confirmed = yes' using errcode = 'check_violation';
  end if;
  drop table public.commission_events, public.commission_payments, public.commission_statement_lines, public.commission_statements,
    public.commission_adjustments, public.visit_contributions, public.visit_contribution_sets, public.commission_agreements, public.commission_settings;
  drop function public.commission_own_access(uuid, uuid), public.commission_available(uuid), public.commission_history_guard(),
    public.commission_rules_valid(jsonb), public.commission_whole_between(jsonb, bigint, bigint);
  delete from public.platform_rollout_studios where rollout_key = 'commissions';
  delete from public.platform_rollouts where key = 'commissions';
  select array_agg(m[1]) into v_keys from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z0-9_]+)''', 'g') m
   where c.conrelid = 'public.platform_rollouts'::regclass and c.conname = 'platform_rollouts_key_check';
  if v_keys is null then raise exception 'commission rollback: could not read the rollout keys' using errcode = 'check_violation'; end if;
  alter table public.platform_rollouts drop constraint platform_rollouts_key_check;
  execute format('alter table public.platform_rollouts add constraint platform_rollouts_key_check check (key in (%s))',
    (select string_agg(quote_literal(k), ', ') from unnest(array_remove(v_keys, 'commissions')) k));
end;
$$;
commit;
