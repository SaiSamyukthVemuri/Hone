-- KAPPA ONLY. Never add this file to a branch that goes to main, and never run it in production.
-- Puts 0501 back to the version of b80b5a422.
-- Legal names frozen on receipts meanwhile are lost with the column. Receipt numbers and snapshots stay.
begin;
set local lock_timeout = '5s';

do $check$
declare v_bad text;
begin
  select string_agg(w.fn, ', ') into v_bad
    from (values
      ('public.payment_receipts_guard()', 'cbf1361f0647d7261f4053bf3caad361'),
      ('public.payment_receipt_snapshot(uuid,text,uuid)', 'd3d6ee2844b299300c5417759793ef9f'),
      ('public.payment_receipt_issue_core(uuid,text,uuid)', 'ca1badc38e80cbf095e65f14135e7441'),
      ('public.issue_payment_receipt(uuid,text,uuid)', '6e65d551933c0175abdfb9abf90a21a7')) w(fn, body_md5)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(w.fn)
   where p.oid is null or pg_catalog.md5(p.prosrc) is distinct from w.body_md5;
  if v_bad is not null then
    raise exception '0501 way back: expected the caught-up 0501, not found for: %', v_bad using errcode = '23514';
  end if;
end;
$check$;

create or replace function public.payment_receipts_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.studios s where s.id = old.studio_id) then return old; end if;
    raise exception 'payment_receipts: a receipt is never deleted' using errcode = '23514';
  end if;
  if (new.id, new.studio_id, new.source, new.payment_id, new.receipt_number, new.issued_at, new.snapshot)
     is distinct from (old.id, old.studio_id, old.source, old.payment_id, old.receipt_number, old.issued_at, old.snapshot) then
    raise exception 'payment_receipts: an issued receipt never changes' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.payment_receipt_snapshot(p_studio_id uuid, p_source text, p_payment_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_appointment uuid; v_method text; v_amount integer; v_currency text; v_paid_at timestamptz;
  v_sale_kind text; v_sale_id uuid; v_settings uuid; v_subtotal integer; v_tax integer; v_tax_date date;
  v_tax_scope text := 'payment';
  v_bill_id uuid; v_bill_total integer; v_client uuid; v_found boolean := false;
  v_out jsonb;
begin
  if p_source = 'charge_attempt' then
    select true, a.client_id, a.appointment_id, 'card', a.amount_cents, a.currency, a.charged_at,
           case when b.id is not null then 'visit_bill' else 'charge_attempt' end, coalesce(b.id, a.id),
           coalesce(b.tax_settings_id, a.tax_settings_id), coalesce(b.subtotal_cents, a.subtotal_cents),
           coalesce(b.tax_cents, a.tax_cents), coalesce(b.tax_date, a.tax_date),
           case when b.id is not null then 'visit_bill' else 'payment' end, b.id, b.total_cents
      into v_found, v_client, v_appointment, v_method, v_amount, v_currency, v_paid_at, v_sale_kind, v_sale_id, v_settings, v_subtotal, v_tax, v_tax_date, v_tax_scope,
           v_bill_id, v_bill_total
    from public.payment_charge_attempts a
    left join public.visit_bills b on b.id = a.visit_bill_id and b.studio_id = a.studio_id
    where a.id = p_payment_id and a.studio_id = p_studio_id;
  elsif p_source = 'visit_external_payment' then
    select true, e.appointment_id, e.method, e.amount_cents, e.currency, coalesce(e.confirmed_at, e.recorded_at),
           'visit_bill', b.id, b.tax_settings_id, b.subtotal_cents, b.tax_cents, b.tax_date, 'visit_bill', b.id, b.total_cents
      into v_found, v_appointment, v_method, v_amount, v_currency, v_paid_at, v_sale_kind, v_sale_id, v_settings, v_subtotal, v_tax, v_tax_date, v_tax_scope,
           v_bill_id, v_bill_total
    from public.visit_external_payments e
    left join public.visit_bills b on b.id = e.bill_id and b.studio_id = e.studio_id
    where e.id = p_payment_id and e.studio_id = p_studio_id;
  elsif p_source = 'settlement' then
    select true, t.appointment_id, t.method, t.amount_cents, t.currency, t.recorded_at,
           'settlement', t.id, t.tax_settings_id, t.subtotal_cents, t.tax_cents, t.tax_date
      into v_found, v_appointment, v_method, v_amount, v_currency, v_paid_at, v_sale_kind, v_sale_id, v_settings, v_subtotal, v_tax, v_tax_date
    from public.appointment_settlements t
    where t.id = p_payment_id and t.studio_id = p_studio_id;
  end if;
  if not coalesce(v_found, false) then return null; end if;
  if v_client is null then
    select ap.client_id into v_client from public.appointments ap where ap.id = v_appointment and ap.studio_id = p_studio_id;
  end if;
  if v_client is null then return null; end if;
  if v_method = 'waived' then v_tax := null; v_subtotal := null; v_settings := null; end if;

  select jsonb_build_object(
    'v', '1',
    'source', p_source,
    'method', v_method,
    'currency', v_currency,
    'amount_paid_cents', case when v_method = 'waived' then 0 else v_amount end,
    'waived_cents', case when v_method = 'waived' then v_amount end,
    'paid_at', v_paid_at,
    'tax_scope', v_tax_scope,
    'bill', case when v_bill_id is not null then jsonb_build_object('id', v_bill_id, 'total_cents', v_bill_total) end,
    'subtotal_cents', v_subtotal,
    'tax_cents', v_tax,
    'tax_date', v_tax_date,
    'tax_registration', (select nullif(btrim(ts.registration_number), '') from public.studio_tax_settings ts
                          where ts.id = v_settings and ts.studio_id = p_studio_id),
    'tax_lines', coalesce((select jsonb_agg(jsonb_build_object('label', l.label, 'rate_milli_pct', l.rate_milli_pct,
                                                               'tax_cents', l.tax_cents) order by l.id)
                           from public.sale_tax_lines l
                           where v_tax > 0 and l.studio_id = p_studio_id and l.sale_kind = v_sale_kind and l.sale_id = v_sale_id),
                          '[]'::jsonb),
    'appointment_id', ap.id,
    'appointment_starts_at', ap.starts_at,
    'service_name', sv.name,
    'client_id', c.id,
    'client_name', c.name,
    'client_preferred_name', c.preferred_name,
    'studio', jsonb_build_object('name', st.name, 'legal_entity_name', st.legal_entity_name, 'address', st.address,
                                 'postcare_contact_email', st.postcare_contact_email, 'owner_email', st.owner_email,
                                 'timezone', coalesce(nullif(btrim(st.timezone), ''), 'America/Toronto'))
  ) into v_out
  from public.studios st
  join public.clients c on c.id = v_client and c.studio_id = st.id
  left join public.appointments ap on ap.id = v_appointment and ap.studio_id = st.id
  left join public.services sv on sv.id = ap.service_id and sv.studio_id = st.id
  where st.id = p_studio_id;
  return v_out;
end;
$$;

create or replace function public.payment_receipt_issue_core(p_studio_id uuid, p_source text, p_payment_id uuid)
returns table (result text, receipt_number integer, issued_at timestamptz, snapshot jsonb, current_state text, refunds jsonb)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  v_number integer;
  v_issued timestamptz;
  v_snapshot jsonb;
begin
  if p_source is null or p_source not in ('charge_attempt', 'visit_external_payment', 'settlement') or p_payment_id is null then
    raise exception 'payment receipts: unknown payment' using errcode = '22023';
  end if;

  select r.receipt_number, r.issued_at, r.snapshot into v_number, v_issued, v_snapshot from public.payment_receipts r
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id;
  if found then
    return query select 'existing'::text, v_number, v_issued, v_snapshot,
      public.payment_receipt_current_state(p_studio_id, p_source, p_payment_id),
      public.payment_receipt_refunds(p_studio_id, p_source, p_payment_id);
    return;
  end if;

  if not public.payment_receipt_eligible(p_studio_id, p_source, p_payment_id) then
    return query select 'not_eligible'::text, null::integer, null::timestamptz, null::jsonb, null::text, null::jsonb; return;
  end if;

  insert into public.payment_receipt_counters (studio_id, last_number) values (p_studio_id, 0) on conflict do nothing;
  perform 1 from public.payment_receipt_counters c where c.studio_id = p_studio_id for update;
  -- A concurrent first call may have issued the number while this one waited for the lock.
  select r.receipt_number, r.issued_at, r.snapshot into v_number, v_issued, v_snapshot from public.payment_receipts r
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id;
  if found then
    return query select 'existing'::text, v_number, v_issued, v_snapshot,
      public.payment_receipt_current_state(p_studio_id, p_source, p_payment_id),
      public.payment_receipt_refunds(p_studio_id, p_source, p_payment_id);
    return;
  end if;

  -- Lock the payment's own row so a correction or void either commits first (and is seen below) or waits for this issue.
  if p_source = 'settlement' then
    perform 1 from public.appointment_settlements t where t.id = p_payment_id and t.studio_id = p_studio_id for update;
  elsif p_source = 'visit_external_payment' then
    perform 1 from public.visit_external_payments e where e.id = p_payment_id and e.studio_id = p_studio_id for update;
  else
    perform 1 from public.payment_charge_attempts a where a.id = p_payment_id and a.studio_id = p_studio_id for update;
  end if;
  if not public.payment_receipt_eligible(p_studio_id, p_source, p_payment_id) then
    return query select 'not_eligible'::text, null::integer, null::timestamptz, null::jsonb, null::text, null::jsonb; return;
  end if;

  v_snapshot := public.payment_receipt_snapshot(p_studio_id, p_source, p_payment_id);
  if v_snapshot is null then
    return query select 'not_eligible'::text, null::integer, null::timestamptz, null::jsonb, null::text, null::jsonb; return;
  end if;
  update public.payment_receipt_counters c set last_number = c.last_number + 1
  where c.studio_id = p_studio_id returning c.last_number into v_number;
  insert into public.payment_receipts (studio_id, source, payment_id, receipt_number, snapshot)
  values (p_studio_id, p_source, p_payment_id, v_number, v_snapshot)
  returning payment_receipts.issued_at into v_issued;
  return query select 'issued'::text, v_number, v_issued, v_snapshot,
    public.payment_receipt_current_state(p_studio_id, p_source, p_payment_id),
    public.payment_receipt_refunds(p_studio_id, p_source, p_payment_id);
end;
$$;

create or replace function public.issue_payment_receipt(p_studio_id uuid, p_source text, p_payment_id uuid)
returns table (result text, receipt_number integer, issued_at timestamptz, snapshot jsonb, current_state text, refunds jsonb)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    raise exception 'payment receipts: owner only' using errcode = '42501';
  end if;
  return query select * from public.payment_receipt_issue_core(p_studio_id, p_source, p_payment_id);
end;
$$;

drop function public.client_card_receipt_refunds(uuid, uuid, uuid);
drop function public.payment_receipt_legal_name(uuid, uuid);
revoke select (id, studio_id, source, payment_id, receipt_number, issued_at, snapshot, send_status, send_claimed_at, sent_at, send_failure_code)
  on public.payment_receipts from service_role;
alter table public.payment_receipts drop column client_legal_name;
grant select on public.payment_receipts to service_role;

commit;
