-- HON-236: a price reduction of a taxed bill reverses its share of the tax (Sam, 11 Dec 2026).
--   - The owner enters the total refunded, tax included; Hone works out the pre-tax amount and the tax reversed.
--   - The sale is the bill chain's first version; its recorded total and tax (so its recorded rate) decide every share.
--   - Rule 4's running totals: a reduction reverses round_half_up(reduced so far x sale tax / sale total), less what earlier
--     reductions that have not failed reversed, never below 0 or above what is left. A full reduction reverses all of it.
--   - The reduced bill version carries the split (tax and pre-tax amount); the sale's tax line is never edited.
--   - A failed card refund gives the price back with exactly the split it had before.
--   - A payment reversal leaves the price and its tax unchanged and reverses no tax.
-- Removes 0446's tax_reduction_unsupported refusal and visit_bill_supersede's taxed-bill refusal. finish_payment_refund
-- (0394) is unchanged: its restore goes through visit_bill_supersede, which now writes the restored split.
-- Order: apply after 0442 and 0446. Nothing is activated: the studio_taxes rollout stays off.
-- ORDER: apply this BEFORE the application change ships; the refund form previews the tax a reduction reverses, which only 0461 records.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.studio_taxes') is null or to_regclass('public.sale_tax_lines') is null
     or to_regprocedure('public.studio_sale_tax(uuid,uuid,integer)') is null
     or to_regprocedure('public.finish_payment_refund(uuid,text,text,text,text,text,integer)') is null
     or not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'payment_refunds' and column_name = 'reversed_tax_cents') then
    raise exception '0461: an object this migration builds on is missing (apply 0442 and 0446 first)' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.payment_refund_sale_tax(uuid,uuid)')) is distinct from '8bf256f27e07d17db8cc6744ea1e0b09' then
    raise exception '0461: public.payment_refund_sale_tax(uuid,uuid) is not the body this migration was written against; re-derive it' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.payment_refunds_tax_guard()')) is distinct from 'eb4f979ff7a4182794a51847713ef405' then
    raise exception '0461: public.payment_refunds_tax_guard() is not the body this migration was written against; re-derive it' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.visit_bill_supersede(uuid,uuid,integer,text,uuid)')) is distinct from '9f931435a3890c725e02c23eab67b32a' then
    raise exception '0461: public.visit_bill_supersede(uuid,uuid,integer,text,uuid) is not the body this migration was written against; re-derive it' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.request_payment_refund(uuid,uuid,uuid,uuid,integer,text,text,uuid)')) is distinct from '45f8f951a795beac2dace6e546a22975' then
    raise exception '0461: public.request_payment_refund(uuid,uuid,uuid,uuid,integer,text,text,uuid) is not the body this migration was written against; re-derive it' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.visit_bill_reduction_tax(uuid,integer)') is not null then
    raise exception '0461: visit_bill_reduction_tax already exists' using errcode = 'check_violation';
  end if;
end;
$$;


-- The tax the next version of bill p_bill carries at total p_new_total; null for an untaxed bill. The sale is the chain's
-- first version (the one ensure_visit_bill taxed). Its tax less the tax reversed by price reductions that have not failed
-- is the tax still on the bill; a lower total takes rule 4's running-totals share of it, kept between 0 and what is left
-- and never more than the amount reduced. A higher total (a failed reduction given back) takes nothing, so the version
-- it writes carries exactly the split it had before that reduction.
create function public.visit_bill_reduction_tax(p_bill uuid, p_new_total integer)
returns integer
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare
  o public.visit_bills%rowtype;
  s public.visit_bills%rowtype;
  v_taken bigint;
  v_reduced bigint;
  v_covered bigint;
  v_step bigint;
begin
  select * into o from public.visit_bills b where b.id = p_bill;
  if not found or o.tax_settings_id is null then
    return null;
  end if;
  select * into s from public.visit_bills b where b.studio_id = o.studio_id and b.appointment_id = o.appointment_id and b.supersedes_id is null;
  if not found or s.tax_settings_id is null then
    raise exception 'visit_bills: the bill''s first version carries no tax' using errcode = '23514';
  end if;
  select coalesce(sum(r.reversed_tax_cents), 0) into v_taken
    from public.payment_refunds r
   where r.studio_id = o.studio_id and r.appointment_id = o.appointment_id and r.kind = 'price_reduction'
     and r.status <> 'failed' and r.reversed_tax_cents is not null;
  if p_new_total >= o.total_cents then
    return s.tax_cents - v_taken;
  end if;
  v_reduced := least(greatest(s.total_cents - p_new_total, 0), s.total_cents);
  v_covered := case when s.total_cents = 0 then 0 else (2 * v_reduced * s.tax_cents + s.total_cents) / (2 * s.total_cents::bigint) end;
  v_step := greatest(0, least(v_covered - v_taken, s.tax_cents - v_taken, o.total_cents - p_new_total));
  return (s.tax_cents - v_taken - v_step)::integer;
end;
$$;

create or replace function public.payment_refund_sale_tax(p_attempt uuid, p_external uuid)
returns table (sale_kind text, sale_id uuid, tax_cents integer)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case when s.id is not null then 'bill' else 'attempt' end, coalesce(s.id, a.id), coalesce(s.tax_cents, a.tax_cents)
    from public.payment_charge_attempts a
    left join public.visit_bills b on b.id = a.visit_bill_id
    left join public.visit_bills s on s.studio_id = b.studio_id and s.appointment_id = b.appointment_id and s.supersedes_id is null
   where p_attempt is not null and a.id = p_attempt
  union all
  select 'bill', s.id, s.tax_cents
    from public.visit_external_payments e
    join public.visit_bills b on b.id = e.bill_id
    join public.visit_bills s on s.studio_id = b.studio_id and s.appointment_id = b.appointment_id and s.supersedes_id is null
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
    left join public.visit_bills b on b.id = coalesce(a.visit_bill_id, e.bill_id)
    left join public.visit_bills s on s.studio_id = b.studio_id and s.appointment_id = b.appointment_id and s.supersedes_id is null
   where r.id <> new.id and r.reversed_tax_cents is not null and r.status <> 'failed'
     and ((v_sale.sale_kind = 'bill' and s.id = v_sale.sale_id)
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
  v_tax integer;
begin
  select * into o from public.visit_bills b where b.studio_id = p_studio and b.appointment_id = p_appointment and b.superseded_at is null for update;
  if not found then raise exception 'visit_bills: no live bill to supersede' using errcode = '23514'; end if;
  v_tax := public.visit_bill_reduction_tax(o.id, p_new_total);
  update public.visit_bills set superseded_at = now(), superseded_by_id = v_new where id = o.id;
  insert into public.visit_bills (id, studio_id, appointment_id, currency, total_cents, reference_fee_cents, fee_adjustment_reason,
                                  created_by_practitioner_id, supersedes_id, supersede_reason, tax_settings_id, tax_date, subtotal_cents, tax_cents)
  values (v_new, o.studio_id, o.appointment_id, o.currency, p_new_total, o.reference_fee_cents, o.fee_adjustment_reason,
          p_actor, o.id, p_reason, case when v_tax is not null then o.tax_settings_id end, case when v_tax is not null then o.tax_date end,
          p_new_total - v_tax, v_tax);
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
  v_reversed integer;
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
    if p_amount_cents > v_bill.total_cents then
      return query select 'exceeds_bill'::text, null::uuid, null::text, null::uuid; return;
    end if;
    v_new_bill := public.visit_bill_supersede(p_studio_id, p_appointment_id, v_bill.total_cents - p_amount_cents, v_reason, actor);
    if v_bill.tax_settings_id is not null then
      select v_bill.tax_cents - b.tax_cents into v_reversed from public.visit_bills b where b.id = v_new_bill;
    end if;
  end if;
  v_status := case when p_attempt_id is not null then 'pending_stripe' else 'succeeded' end;
  insert into public.payment_refunds as r (studio_id, appointment_id, attempt_id, external_payment_id, amount_cents, currency, kind, reason, status,
                                           reduced_bill_id, submission_id, requested_by_practitioner_id, confirmed_by_practitioner_id, reversed_tax_cents)
  values (p_studio_id, p_appointment_id, p_attempt_id, p_external_payment_id, p_amount_cents, v_ccy, p_kind, v_reason, v_status,
          v_new_bill, p_submission_id, actor, case when p_external_payment_id is not null then actor end, v_reversed)
  returning r.id into v_id;
  return query select 'requested'::text, v_id, v_status, v_new_bill;
end;
$$;

revoke all privileges on function public.visit_bill_reduction_tax(uuid, integer) from public, anon, authenticated, service_role;

do $$
declare
  f text;
  r text;
begin
  foreach f in array array[
      'public.visit_bill_reduction_tax(uuid,integer)', 'public.payment_refund_sale_tax(uuid,uuid)', 'public.payment_refunds_tax_guard()',
      'public.visit_bill_supersede(uuid,uuid,integer,text,uuid)'] loop
    foreach r in array array['public', 'anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(r, f, 'execute') then
        raise exception '0461: % can execute %', r, f using errcode = '55000';
      end if;
    end loop;
  end loop;
  if has_function_privilege('anon', 'public.request_payment_refund(uuid,uuid,uuid,uuid,integer,text,text,uuid)', 'execute')
     or has_function_privilege('service_role', 'public.request_payment_refund(uuid,uuid,uuid,uuid,integer,text,text,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.request_payment_refund(uuid,uuid,uuid,uuid,integer,text,text,uuid)', 'execute') then
    raise exception '0461: request_payment_refund privileges changed' using errcode = '55000';
  end if;
end;
$$;

commit;
