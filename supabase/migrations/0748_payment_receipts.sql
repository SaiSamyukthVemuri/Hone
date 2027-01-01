-- ORDER: apply this BEFORE the application change ships
-- 0748: one permanent, numbered receipt for each payment (card, cash, e-transfer, other) and each waived fee.
--
-- payment_receipts holds the number (1, 2, 3 within a studio) and the receipt as it was issued. Both are written once, by
-- the database, from database rows. The one change allowed afterwards is removing a client's name and card digits for an
-- approved erasure request, by hand as the database owner. What happened to the payment later (refund, correction, undo) is read live and
-- returned beside the frozen receipt. No role reads or writes the table directly.
--
--   issue_payment_receipts          owner, signed in
--   issue_client_payment_receipts   service_role, for the portal after its session check; never returns the legal name
--   list_client_payment_receipts    service_role, for the portal: one client's payments that can have a receipt
--
-- Only the two issue commands write. They take one advisory lock for each studio and lock no payment row. Any other open
-- migration may apply before or after this one: 0744's undo sets superseded_at without a replacement, which is read here
-- as "undone", and this table has no currency, account or cents column for 0746 to refuse on.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.sale_tax_lines') is null
     or to_regclass('public.visit_external_payments') is null
     or to_regclass('public.payment_refund_reviews') is null
     or to_regclass('public.client_legal_identities') is null
     or to_regprocedure('public.session_actor_practitioner(uuid)') is null
     or to_regprocedure('public.is_studio_owner(uuid)') is null then
    raise exception '0748: an object this migration builds on is missing' using errcode = 'check_violation';
  end if;
end;
$$;

create table public.payment_receipts (
  id              uuid primary key default gen_random_uuid(),
  studio_id       uuid not null references public.studios (id) on delete cascade,
  source          text not null check (source in ('charge_attempt', 'visit_external_payment', 'settlement')),
  payment_id      uuid not null,
  receipt_number  integer not null check (receipt_number >= 1),
  issued_at       timestamptz not null default now(),
  snapshot        jsonb not null check (jsonb_typeof(snapshot) = 'object' and snapshot ->> 'v' = '1'),
  constraint payment_receipts_one_per_payment unique (studio_id, source, payment_id),
  constraint payment_receipts_number_unique unique (studio_id, receipt_number)
);

create function public.payment_receipts_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.studios s where s.id = old.studio_id) then return old; end if;
  -- Constraint: an approved erasure nulls all of these at once and changes nothing else, so no name can be put back.
  if tg_op = 'UPDATE' and to_jsonb(new) = to_jsonb(old) || jsonb_build_object('snapshot',
       old.snapshot || '{"client_name": null, "client_preferred_name": null, "client_legal_name": null}'
       || case when jsonb_typeof(old.snapshot -> 'card') = 'object'
            then jsonb_build_object('card', (old.snapshot -> 'card') || '{"last4": null}') else '{}' end) then return new; end if;
  raise exception 'payment_receipts: an issued receipt never changes' using errcode = '23514';
end;
$$;
create trigger payment_receipts_guard_trg before update or delete on public.payment_receipts
  for each row execute function public.payment_receipts_guard();

alter table public.payment_receipts enable row level security;
revoke all on public.payment_receipts from public, anon, authenticated, service_role;

-- The receipt as it will be frozen, or null unless the payment is collected (or waived) and current right now.
create function public.payment_receipt_snapshot(p_studio_id uuid, p_source text, p_payment_id uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  with payment as (
    select a.client_id, a.appointment_id, 'card'::text as method, a.amount_cents, null::integer as fee_cents, a.currency,
           a.charged_at as paid_at, null::timestamptz as recorded_at, 'charge_attempt'::text as sale_kind, a.id as sale_id, a.visit_bill_id as bill_id,
           a.tax_settings_id, a.subtotal_cents, a.tax_cents, a.tax_date,
           jsonb_build_object('reason', a.charge_reason, 'livemode', a.stripe_livemode, 'last4', (
             select nullif(btrim(m.last4), '') from public.client_payment_methods m
              where m.id = a.client_payment_method_id and m.studio_id = a.studio_id and m.client_id = a.client_id)) as card
      from public.payment_charge_attempts a
     where p_source = 'charge_attempt' and a.id = p_payment_id and a.studio_id = p_studio_id and a.status = 'succeeded'
       and nullif(a.stripe_payment_intent_id, '') is not null and a.charged_at is not null
    union all
    select null, e.appointment_id, e.method, e.amount_cents, null, e.currency, e.confirmed_at, e.recorded_at, 'visit_bill', e.bill_id,
           e.bill_id, null, null, null, null, null
      from public.visit_external_payments e
     where p_source = 'visit_external_payment' and e.id = p_payment_id and e.studio_id = p_studio_id
       and e.state = 'confirmed' and e.voided_at is null and e.confirmed_at is not null
    union all
    select null, t.appointment_id, t.method, t.amount_cents,
           case when t.method = 'waived' then coalesce(nullif(t.quoted_amount_cents, 0), t.reference_fee_cents) end,
           t.currency, t.recorded_at, t.recorded_at, 'settlement', t.id, null,
           case when t.method <> 'waived' then t.tax_settings_id end, case when t.method <> 'waived' then t.subtotal_cents end,
           case when t.method <> 'waived' then t.tax_cents end, case when t.method <> 'waived' then t.tax_date end, null
      from public.appointment_settlements t
     where p_source = 'settlement' and t.id = p_payment_id and t.studio_id = p_studio_id and t.superseded_at is null
       and t.amount_cents > 0 and t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external', 'waived')
  ), sale as (
    select p.client_id, p.appointment_id, p.method, p.amount_cents, p.fee_cents, p.currency, p.paid_at, p.recorded_at, p.card,
           b.id as bill_id, b.total_cents as bill_total_cents,
           case when b.id is null then p.sale_kind else 'visit_bill' end as sale_kind, coalesce(b.id, p.sale_id) as sale_id,
           case when b.id is null then p.tax_settings_id else b.tax_settings_id end as tax_settings_id,
           case when b.id is null then p.subtotal_cents else b.subtotal_cents end as subtotal_cents,
           case when b.id is null then p.tax_cents else b.tax_cents end as tax_cents,
           case when b.id is null then p.tax_date else b.tax_date end as tax_date
      from payment p
      left join public.visit_bills b on b.id = p.bill_id and b.studio_id = p_studio_id
     where p.bill_id is null or b.id is not null
  ), lines as (
    select jsonb_agg(jsonb_build_object('label', l.label, 'rate_milli_pct', l.rate_milli_pct, 'tax_cents', l.tax_cents) order by l.id) as items,
           sum(l.tax_cents) as total
      from sale s
      join public.sale_tax_lines l on l.studio_id = p_studio_id and l.sale_kind = s.sale_kind and l.sale_id = s.sale_id
     where s.tax_cents > 0
  )
  select jsonb_build_object(
    'v', '1', 'method', s.method, 'currency', s.currency, 'amount_cents', s.amount_cents, 'fee_cents', s.fee_cents,
    'paid_at', s.paid_at, 'recorded_at', s.recorded_at, 'card', s.card,
    'visit_total_cents', s.bill_total_cents,
    'subtotal_cents', s.subtotal_cents, 'tax_cents', s.tax_cents, 'tax_date', s.tax_date,
    'tax_registration', (select nullif(btrim(x.registration_number), '') from public.studio_tax_settings x
                          where x.id = s.tax_settings_id and x.studio_id = p_studio_id),
    -- A bill revised by a refund carries its tax without lines, so lines are kept only when they add up.
    'tax_lines', case when n.total = s.tax_cents then n.items else '[]'::jsonb end,
    'appointment_starts_at', ap.starts_at, 'service_name', sv.name,
    'client_id', c.id, 'client_name', c.name, 'client_preferred_name', c.preferred_name,
    'client_legal_name', (select nullif(concat_ws(' ', nullif(btrim(i.legal_given_name), ''), nullif(btrim(i.legal_middle_name), ''),
                                                  nullif(btrim(i.legal_family_name), '')), '')
                            from public.client_legal_identities i where i.client_id = c.id and i.studio_id = p_studio_id),
    'studio', jsonb_build_object('name', st.name, 'address', st.address,
                                 'postcare_contact_email', st.postcare_contact_email, 'owner_email', st.owner_email,
                                 'timezone', coalesce(nullif(btrim(st.timezone), ''), 'America/Toronto')))
    from sale s
    cross join lines n
    join public.studios st on st.id = p_studio_id
    left join public.appointments ap on ap.id = s.appointment_id and ap.studio_id = p_studio_id
    left join public.services sv on sv.id = ap.service_id and sv.studio_id = p_studio_id
    join public.clients c on c.id = coalesce(s.client_id, ap.client_id) and c.studio_id = p_studio_id;
$$;

-- What happened to the payment since: never part of the frozen receipt.
create function public.payment_receipt_live(p_studio_id uuid, p_source text, p_payment_id uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
    'state', case p_source
      when 'settlement' then (select case when t.superseded_at is null then 'current'
                                          when t.superseded_by_settlement_id is null then 'undone' else 'corrected' end
        from public.appointment_settlements t where t.id = p_payment_id and t.studio_id = p_studio_id)
      else 'current' end,
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'currency', r.currency, 'amount_cents', r.amount_cents,
                                                             'status', r.status, 'reversed_tax_cents', r.reversed_tax_cents) order by r.id)
        from public.payment_refunds r
       where r.studio_id = p_studio_id and not r.legacy
         and ((p_source = 'charge_attempt' and r.attempt_id = p_payment_id)
           or (p_source = 'visit_external_payment' and r.external_payment_id = p_payment_id))), '[]'::jsonb),
    'charge', case when p_source = 'charge_attempt' then (select jsonb_build_object(
        'stripe_payment_intent_id', a.stripe_payment_intent_id, 'stripe_charge_id', a.stripe_charge_id,
        'refund_status', a.refund_status, 'refund_amount_cents', a.refund_amount_cents, 'stripe_refund_status', a.stripe_refund_status,
        'stripe_refund_id', a.stripe_refund_id, 'stripe_charge_refund_event_id', a.stripe_charge_refund_event_id,
        'under_review', exists (select 1 from public.payment_refund_reviews v
                                 where v.studio_id = p_studio_id and v.attempt_id = a.id and v.resolved_at is null))
        from public.payment_charge_attempts a where a.id = p_payment_id and a.studio_id = p_studio_id) end);
$$;

-- Shared by the owner and portal commands, which authorize first. A payment that is not this client's, not collected, or
-- a card charge of the other Stripe mode is left out of the answer and gets no number.
create function public.payment_receipts_issue_core(p_studio_id uuid, p_client_id uuid, p_sources text[], p_payment_ids uuid[], p_livemode boolean)
returns table (source text, payment_id uuid, receipt_number integer, snapshot jsonb, live jsonb)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  v_last integer;
begin
  if p_studio_id is null or p_client_id is null or p_livemode is null or coalesce(cardinality(p_payment_ids), 0) not between 1 and 500
     or cardinality(p_sources) is distinct from cardinality(p_payment_ids) then
    raise exception 'payment receipts: unknown payment' using errcode = '22023';
  end if;

  if exists (select 1 from unnest(p_sources, p_payment_ids) as k (source, id)
              where not exists (select 1 from public.payment_receipts r
                                 where r.studio_id = p_studio_id and r.source = k.source and r.payment_id = k.id)) then
    perform pg_advisory_xact_lock(hashtextextended('payment_receipts:' || p_studio_id::text, 0));
    select coalesce(max(r.receipt_number), 0) into v_last from public.payment_receipts r where r.studio_id = p_studio_id;
    -- One statement, so one view of the data: the payment that is checked is the payment that is frozen.
    with asked as materialized (
      select k.source, k.id, public.payment_receipt_snapshot(p_studio_id, k.source, k.id) as snapshot
        from (select distinct u.source, u.id from unnest(p_sources, p_payment_ids) as u (source, id)) k
       where not exists (select 1 from public.payment_receipts r
                          where r.studio_id = p_studio_id and r.source = k.source and r.payment_id = k.id)
    )
    insert into public.payment_receipts (studio_id, source, payment_id, receipt_number, snapshot)
    select p_studio_id, a.source, a.id,
           v_last + row_number() over (order by (a.snapshot ->> 'paid_at')::timestamptz, a.id), a.snapshot
      from asked a
     where a.snapshot ->> 'client_id' = p_client_id::text
       and coalesce((a.snapshot #>> '{card,livemode}')::boolean, p_livemode) = p_livemode;
  end if;

  return query
    select r.source, r.payment_id, r.receipt_number, r.snapshot, public.payment_receipt_live(p_studio_id, r.source, r.payment_id)
      from public.payment_receipts r
     where r.studio_id = p_studio_id and r.snapshot ->> 'client_id' = p_client_id::text
       and (r.source, r.payment_id) in (select u.source, u.id from unnest(p_sources, p_payment_ids) as u (source, id))
       and coalesce((r.snapshot #>> '{card,livemode}')::boolean, p_livemode) = p_livemode;
end;
$$;

create function public.issue_payment_receipts(p_studio_id uuid, p_client_id uuid, p_sources text[], p_payment_ids uuid[], p_livemode boolean)
returns table (source text, payment_id uuid, receipt_number integer, snapshot jsonb, live jsonb)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    raise exception 'payment receipts: owner only' using errcode = '42501';
  end if;
  return query select * from public.payment_receipts_issue_core(p_studio_id, p_client_id, p_sources, p_payment_ids, p_livemode);
end;
$$;

create function public.issue_client_payment_receipts(p_studio_id uuid, p_client_id uuid, p_sources text[], p_payment_ids uuid[], p_livemode boolean)
returns table (source text, payment_id uuid, receipt_number integer, snapshot jsonb, live jsonb)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if not exists (select 1 from public.clients c where c.id = p_client_id and c.studio_id = p_studio_id and c.archived_at is null) then return; end if;
  return query select i.source, i.payment_id, i.receipt_number, i.snapshot - 'client_legal_name', i.live
    from public.payment_receipts_issue_core(p_studio_id, p_client_id, p_sources, p_payment_ids, p_livemode) i;
end;
$$;

create function public.list_client_payment_receipts(p_studio_id uuid, p_client_id uuid, p_livemode boolean, p_include_recorded boolean)
returns table (source text, payment_id uuid, method text, amount_cents integer, currency text, paid_at timestamptz)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  with client as (
    select c.id from public.clients c where c.id = p_client_id and c.studio_id = p_studio_id and c.archived_at is null
  ), visits as (
    select ap.id from public.appointments ap join client c on c.id = ap.client_id where ap.studio_id = p_studio_id and p_include_recorded
  )
  select 'charge_attempt'::text, a.id, 'card'::text, a.amount_cents, a.currency, a.charged_at
    from public.payment_charge_attempts a join client c on c.id = a.client_id
   where a.studio_id = p_studio_id and a.status = 'succeeded' and a.stripe_livemode = p_livemode
     and nullif(a.stripe_payment_intent_id, '') is not null and a.charged_at is not null
  union all
  select 'visit_external_payment', e.id, e.method, e.amount_cents, e.currency, e.confirmed_at
    from public.visit_external_payments e join visits v on v.id = e.appointment_id
   where e.studio_id = p_studio_id and e.state = 'confirmed' and e.voided_at is null and e.confirmed_at is not null
  union all
  select 'settlement', t.id, t.method, t.amount_cents, t.currency, t.recorded_at
    from public.appointment_settlements t join visits v on v.id = t.appointment_id
   where t.studio_id = p_studio_id and t.superseded_at is null and t.amount_cents > 0
     and t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external', 'waived')
  order by 6 desc, 2;
$$;

revoke all on function public.payment_receipts_guard() from public, anon, authenticated, service_role;
revoke all on function public.payment_receipt_snapshot(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.payment_receipt_live(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function public.payment_receipts_issue_core(uuid, uuid, text[], uuid[], boolean) from public, anon, authenticated, service_role;
revoke all on function public.issue_payment_receipts(uuid, uuid, text[], uuid[], boolean) from public, anon, service_role;
revoke all on function public.issue_client_payment_receipts(uuid, uuid, text[], uuid[], boolean) from public, anon, authenticated;
revoke all on function public.list_client_payment_receipts(uuid, uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.issue_payment_receipts(uuid, uuid, text[], uuid[], boolean) to authenticated;
grant execute on function public.issue_client_payment_receipts(uuid, uuid, text[], uuid[], boolean) to service_role;
grant execute on function public.list_client_payment_receipts(uuid, uuid, boolean, boolean) to service_role;

commit;
