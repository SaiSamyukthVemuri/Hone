-- Undo 0671. Refuses while any studio has claims or recorded insurer payments, unless the operator says the records may go:
--   set local hone.insurance_rollback_confirmed = 'yes';
-- Money an insurer paid stays where it was recorded: visit_external_payments, payment_refunds and visit_bills are not touched.
-- To hide insurance without losing anything, set the 'insurance' rollout to 'off' instead. Undo this before 0670.
begin;
set local lock_timeout = '5s';
do $$
declare v_def text; v_new constant text := 'not public.visit_takes_bill_payments(p_studio_id, p_appointment_id)'; v_old constant text := 'not public.platform_rollout_enabled_for(''split_payments'', p_studio_id)';
begin
  if (exists (select 1 from public.insurance_claims) or exists (select 1 from public.insurance_payments)) and coalesce(current_setting('hone.insurance_rollback_confirmed', true), '') <> 'yes' then
    raise exception '0671 down: insurance claims exist' using errcode = 'check_violation';
  end if;
  v_def := pg_get_functiondef('public.ensure_visit_bill(uuid,uuid,integer,text,boolean)'::regprocedure);
  if length(v_def) - length(replace(v_def, v_new, '')) <> length(v_new) then
    raise exception '0671 down: ensure_visit_bill is not the version 0671 left' using errcode = 'check_violation';
  end if;
  execute replace(v_def, v_new, v_old);
end;
$$;
drop trigger visit_bills_keep_insurance on public.visit_bills;
create or replace function public.visit_takes_bill_payments(p_studio_id uuid, p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select public.platform_rollout_enabled_for('split_payments', p_studio_id)
      or exists (select 1 from public.visit_bills b
                  where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id
                    and b.superseded_at is null and b.opening_settlement_id is not null);
$$;
create or replace function public.insurance_visit_locked(p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$ select false $$;
drop table public.insurance_payments, public.insurance_claim_events, public.insurance_claims, public.insurance_batches;
drop function public.insurance_waiting_visits(uuid, uuid[]), public.insurance_batch_sent(uuid, uuid, uuid, jsonb), public.insurance_make_batch(uuid, uuid, uuid[], jsonb), public.insurance_review_credit(uuid, uuid, text),
  public.insurance_reverse_payment(uuid, uuid, text), public.insurance_record_payment(uuid, uuid, uuid, boolean, jsonb), public.insurance_open_bill(uuid, uuid, boolean), public.insurance_claim_act(uuid, uuid, integer, text, uuid, jsonb),
  public.insurance_prepare_claim(uuid, uuid, uuid, uuid, jsonb), public.insurance_owner(uuid), public.insurance_lines_valid(jsonb), public.insurance_claim_missing(jsonb, jsonb, integer), public.insurance_claim_facts(uuid, uuid, uuid),
  public.insurance_bill_opened(), public.insurance_covers(uuid, uuid), public.insurance_money_guard();
commit;
