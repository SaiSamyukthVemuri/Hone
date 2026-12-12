-- Rollback of 0461. Refuses once any tax has been reversed or any reduced bill carries a tax split: putting the 0446
-- bodies back would leave those records with no command that understands them.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.payment_refunds where reversed_tax_cents is not null)
     or exists (select 1 from public.visit_bills where supersedes_id is not null and tax_settings_id is not null) then
    raise exception '0461 rollback: a tax reversal exists; refusing' using errcode = '55000';
  end if;
end;
$$;

create or replace function public.payment_refund_sale_tax(p_attempt uuid, p_external uuid)
returns table (sale_kind text, sale_id uuid, tax_cents integer)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case when b.id is not null then 'bill' else 'attempt' end, coalesce(b.id, a.id), coalesce(b.tax_cents, a.tax_cents)
    from public.payment_charge_attempts a left join public.visit_bills b on b.id = a.visit_bill_id
   where p_attempt is not null and a.id = p_attempt
  union all
  select 'bill', b.id, b.tax_cents
    from public.visit_external_payments e join public.visit_bills b on b.id = e.bill_id
   where p_attempt is null and e.id = p_external;
$$;

create or replace function public.payment_refunds_tax_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
declare
  v_sale record;
  v_taken bigint;
begin
  if tg_op = 'UPDATE' and old.reversed_tax_cents is not null and new.reversed_tax_cents is distinct from old.reversed_tax_cents then
    raise exception 'payment_refunds: the tax a refund reverses is fixed once recorded' using errcode = '23514';
  end if;
  if new.reversed_tax_cents is null or (tg_op = 'UPDATE' and old.reversed_tax_cents is not null) then
    return new;
  end if;
  select * into v_sale from public.payment_refund_sale_tax(new.attempt_id, new.external_payment_id);
  if not found or v_sale.tax_cents is null then
    raise exception 'payment_refunds: a tax reversal needs a taxed sale' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('payment_refund_tax:' || v_sale.sale_id::text, 0));
  select coalesce(sum(r.reversed_tax_cents), 0) into v_taken
    from public.payment_refunds r
    left join public.payment_charge_attempts a on a.id = r.attempt_id
    left join public.visit_external_payments e on e.id = r.external_payment_id
   where r.id <> new.id and r.reversed_tax_cents is not null and r.status <> 'failed'
     and ((v_sale.sale_kind = 'bill' and coalesce(a.visit_bill_id, e.bill_id) = v_sale.sale_id)
       or (v_sale.sale_kind = 'attempt' and r.attempt_id = v_sale.sale_id));
  if v_taken + new.reversed_tax_cents > v_sale.tax_cents or new.reversed_tax_cents > new.amount_cents then
    raise exception 'payment_refunds: tax reversals would exceed the tax charged on the sale' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.visit_bill_supersede(p_studio uuid, p_appointment uuid, p_new_total integer, p_reason text, p_actor uuid)
returns uuid
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  o public.visit_bills%rowtype;
  v_new uuid := gen_random_uuid();
begin
  select * into o from public.visit_bills b where b.studio_id = p_studio and b.appointment_id = p_appointment and b.superseded_at is null for update;
  if not found then raise exception 'visit_bills: no live bill to supersede' using errcode = '23514'; end if;
  if o.tax_settings_id is not null then
    raise exception 'visit_bills: a bill with tax recorded cannot be superseded until tax reversal exists' using errcode = '23514';
  end if;
  update public.visit_bills set superseded_at = now(), superseded_by_id = v_new where id = o.id;
  insert into public.visit_bills (id, studio_id, appointment_id, currency, total_cents, reference_fee_cents, fee_adjustment_reason,
                                  created_by_practitioner_id, supersedes_id, supersede_reason)
  values (v_new, o.studio_id, o.appointment_id, o.currency, p_new_total, o.reference_fee_cents, o.fee_adjustment_reason,
          p_actor, o.id, p_reason);
  return v_new;
end;
$$;

create or replace function public.request_payment_refund(
  p_studio_id uuid, p_appointment_id uuid, p_attempt_id uuid, p_external_payment_id uuid,
  p_amount_cents integer, p_kind text, p_reason text, p_submission_id uuid
) returns table (result text, refund_id uuid, status text, bill_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_reason text := nullif(btrim(p_reason), '');
  v_ccy text;
  v_appt uuid;
  v_refundable integer;
  v_bill public.visit_bills%rowtype;
  v_new_bill uuid;
  v_status text;
  v_prior public.payment_refunds%rowtype;
  v_id uuid;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if p_appointment_id is null or p_submission_id is null or (p_attempt_id is null) = (p_external_payment_id is null)
     or p_amount_cents is null or p_amount_cents not between 1 and 200000
     or p_kind is null or p_kind not in ('price_reduction', 'payment_reversal')
     or v_reason is null or length(v_reason) > 500 then
    return query select 'invalid_input'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if not public.platform_rollout_enabled_for('split_payments', p_studio_id) then
    return query select 'split_payments_off'::text, null::uuid, null::text, null::uuid; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  select * into v_prior from public.payment_refunds r where r.studio_id = p_studio_id and r.submission_id = p_submission_id;
  if found then
    if v_prior.amount_cents is distinct from p_amount_cents or v_prior.appointment_id is distinct from p_appointment_id
       or v_prior.attempt_id is distinct from p_attempt_id or v_prior.external_payment_id is distinct from p_external_payment_id then
      return query select 'submission_reused'::text, null::uuid, null::text, null::uuid; return;
    end if;
    return query select 'already_requested'::text, v_prior.id, v_prior.status, v_prior.reduced_bill_id; return;
  end if;
  select * into v_bill from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null;
  if not found then
    return query select 'no_bill'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if p_attempt_id is not null then
    select a.appointment_id, a.currency into v_appt, v_ccy from public.payment_charge_attempts a
     where a.id = p_attempt_id and a.studio_id = p_studio_id and a.status = 'succeeded' and a.visit_bill_id is not null;
  else
    select e.appointment_id, e.currency into v_appt, v_ccy from public.visit_external_payments e
     where e.id = p_external_payment_id and e.studio_id = p_studio_id and e.state = 'confirmed';
  end if;
  if not found or v_appt is distinct from p_appointment_id then
    return query select 'payment_not_refundable'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if p_attempt_id is not null and exists (select 1 from public.payment_refund_reviews v where v.attempt_id = p_attempt_id and v.resolved_at is null) then
    return query select 'review_open'::text, null::uuid, null::text, null::uuid; return;
  end if;
  v_refundable := public.payment_refundable_cents(p_attempt_id, p_external_payment_id);
  if v_refundable is null or p_amount_cents > v_refundable then
    return query select 'exceeds_refundable'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if p_kind = 'price_reduction' then
    if v_bill.tax_settings_id is not null then
      return query select 'tax_reduction_unsupported'::text, null::uuid, null::text, null::uuid; return;
    end if;
    if p_amount_cents > v_bill.total_cents then
      return query select 'exceeds_bill'::text, null::uuid, null::text, null::uuid; return;
    end if;
    v_new_bill := public.visit_bill_supersede(p_studio_id, p_appointment_id, v_bill.total_cents - p_amount_cents, v_reason, actor);
  end if;
  v_status := case when p_attempt_id is not null then 'pending_stripe' else 'succeeded' end;
  insert into public.payment_refunds as r (studio_id, appointment_id, attempt_id, external_payment_id, amount_cents, currency, kind, reason, status,
                                           reduced_bill_id, submission_id, requested_by_practitioner_id, confirmed_by_practitioner_id)
  values (p_studio_id, p_appointment_id, p_attempt_id, p_external_payment_id, p_amount_cents, v_ccy, p_kind, v_reason, v_status,
          v_new_bill, p_submission_id, actor, case when p_external_payment_id is not null then actor end)
  returning r.id into v_id;
  return query select 'requested'::text, v_id, v_status, v_new_bill;
end;
$$;

drop function public.visit_bill_reduction_tax(uuid, integer);

commit;
