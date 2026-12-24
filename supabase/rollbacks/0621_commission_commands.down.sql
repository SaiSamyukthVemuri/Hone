-- Rollback for 0621_commission_commands.sql. Drops the reader and the commands; no data is touched.
begin;
set local lock_timeout = '5s';
drop function if exists public.void_commission_payment(uuid, uuid, text), public.record_commission_payment(uuid, uuid, date, text, uuid),
  public.finalize_commission_statement(uuid, uuid, text, date, date, boolean, text, jsonb, uuid),
  public.add_commission_adjustment(uuid, uuid, text, text, bigint, date, text, uuid, uuid), public.save_visit_contributions(uuid, jsonb, uuid),
  public.add_commission_agreement(uuid, uuid, integer, date, date, jsonb, boolean, uuid),
  public.save_commission_settings(uuid, integer, boolean, date, text, date, boolean), public.commission_owner_actor(uuid), public.commission_refusal(uuid),
  public.commission_source(uuid, boolean), public.commission_own_source(uuid, uuid, boolean), public.commission_records(uuid, boolean), public.commission_unlinked(uuid, boolean),
  public.commission_mode_ok(uuid, boolean), public.commission_lines_ok(uuid, uuid, text, date, date, jsonb, jsonb), public.commission_access(uuid), public.commission_fingerprint(uuid, jsonb), public.commission_visits(uuid, boolean);
commit;
