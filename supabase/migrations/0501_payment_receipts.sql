-- ORDER: apply this BEFORE the application change ships
-- 0501 (unified receipts, Sam, 16 Dec 2026): one receipt per payment, whatever the method, with a short number that is
-- unique within the studio and never changes, and a send claim so a receipt email goes out at most once at a time.
--
--   payment_receipts            one row per receipted payment: (studio, source, payment) is unique, and so is
--                               (studio, receipt_number). source names the payment's table: a card charge
--                               (payment_charge_attempts), a studio-recorded split payment (visit_external_payments) or a
--                               legacy single-outcome settlement (appointment_settlements, waivers included).
--   payment_receipt_counters    the studio's last issued number. Issuing locks this row, so numbers are issued one at a
--                               time per studio, in order, with no gaps and no duplicates.
--
--   issue_payment_receipt(studio, source, payment)          owner only. Returns the payment's number and frozen
--                                                           snapshot, issuing both on the first call. Idempotent: a
--                                                           repeat returns the same number and the same snapshot.
--   list_client_payment_receipts(studio, client)             service_role only, for the client portal: that client's
--                                                           receiptable payments (outstanding balances excluded).
--   issue_client_payment_receipt(studio, client, source, payment)
--                                                           service_role only, for the client portal after the app's
--                                                           portal ownership check. Re-checks in SQL that the payment
--                                                           belongs to that client of that studio.
--   client_card_receipt_refunds(studio, client, attempt)     service_role only, for the client portal: the refunds and the
--                                                           open refund review of that client's own card charge, so the
--                                                           client's card receipt shows what was returned.
--   claim_payment_receipt_send(studio, source, payment)     owner only. Takes the send claim (none or failed -> sending).
--   settle_payment_receipt_send(studio, source, payment, outcome, failure_code)
--                                                           owner only. sending -> sent, failed, or released (none).
--
-- FROZEN. snapshot is written once, at issue, by payment_receipt_snapshot from database rows only (never from the
-- caller): amounts, a waiver's original fee, currency, method, subtotal, tax and its itemized lines, the tax
-- registration of the sale's own tax settings version, payment and appointment dates, service, client name and the
-- studio's business details. A later edit to the studio, client, service or tax settings never changes an issued receipt. Refunds, voids and
-- supersessions are read live and shown after the frozen sale, so the original history stays as issued.
--
-- LEGAL NAME. client_legal_name is frozen at issue beside the snapshot, not inside it: legal names are readable only by the
-- studio's signed-in members (0266), never by service_role, and the portal commands return the snapshot to service_role.
-- service_role has no grant on that column, and only issue_payment_receipt (owner only) returns it.
--
-- PREREQUISITES. Reads sale_tax_lines and the tax columns of 0442, 0446 and 0460, so those apply first.
--
-- HISTORY. Nothing here writes a payment row. A number, once issued, is never edited or deleted (the guard
-- refuses it); a studio's erasure cascades. The card's own 0076 receipt columns are untouched and keep serving the card
-- email; this table is what non-card receipts send through.
--
-- WHO. Every command resolves the actor with session_actor_practitioner and refuses anyone but an owner of the studio.
-- EXECUTE is revoked from public, anon and service_role and granted to authenticated only. The tables are readable by
-- the studio's owners and service_role; nobody writes them directly. The three portal commands
-- (list_client_payment_receipts, issue_client_payment_receipt, client_card_receipt_refunds) are service_role only:
-- revoked from public, anon and authenticated.
begin;
set local lock_timeout = '5s';

create table public.payment_receipt_counters (
  studio_id    uuid primary key references public.studios (id) on delete cascade,
  last_number  integer not null check (last_number >= 0)
);

create table public.payment_receipts (
  id                 uuid primary key default gen_random_uuid(),
  studio_id          uuid not null references public.studios (id) on delete cascade,
  source             text not null check (source in ('charge_attempt', 'visit_external_payment', 'settlement')),
  payment_id         uuid not null,
  receipt_number     integer not null check (receipt_number >= 1),
  issued_at          timestamptz not null default now(),
  snapshot           jsonb not null check (jsonb_typeof(snapshot) = 'object' and snapshot ->> 'v' = '1'),
  client_legal_name  text,
  send_status        text check (send_status in ('sending', 'sent', 'failed')),
  send_claimed_at    timestamptz,
  sent_at            timestamptz,
  send_failure_code  text check (send_failure_code is null or send_failure_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  constraint payment_receipts_one_per_payment unique (studio_id, source, payment_id),
  constraint payment_receipts_number_unique unique (studio_id, receipt_number),
  constraint payment_receipts_send_evidence_check check (
    (send_status is null and send_claimed_at is null and sent_at is null and send_failure_code is null)
    or (send_status = 'sending' and send_claimed_at is not null and sent_at is null and send_failure_code is null)
    or (send_status = 'sent' and send_claimed_at is not null and sent_at is not null and send_failure_code is null)
    or (send_status = 'failed' and send_claimed_at is not null and sent_at is null and send_failure_code is not null)
  )
);

create function public.payment_receipts_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.studios s where s.id = old.studio_id) then return old; end if;
    raise exception 'payment_receipts: a receipt is never deleted' using errcode = '23514';
  end if;
  if (new.id, new.studio_id, new.source, new.payment_id, new.receipt_number, new.issued_at, new.snapshot, new.client_legal_name)
     is distinct from (old.id, old.studio_id, old.source, old.payment_id, old.receipt_number, old.issued_at, old.snapshot, old.client_legal_name) then
    raise exception 'payment_receipts: an issued receipt never changes' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger payment_receipts_guard_trg before update or delete on public.payment_receipts
  for each row execute function public.payment_receipts_guard();

alter table public.payment_receipt_counters enable row level security;
alter table public.payment_receipts enable row level security;
create policy "payment_receipts_owner_select" on public.payment_receipts for select to authenticated
  using (public.is_studio_owner(payment_receipts.studio_id));
revoke all on public.payment_receipt_counters from public, anon, authenticated, service_role;
revoke all on public.payment_receipts from public, anon, authenticated, service_role;
grant select on public.payment_receipts to authenticated;
grant select (id, studio_id, source, payment_id, receipt_number, issued_at, snapshot, send_status, send_claimed_at, sent_at, send_failure_code)
  on public.payment_receipts to service_role;

-- A payment can be receipted only while it is a current, collected (or waived) payment of this studio.
create function public.payment_receipt_eligible(p_studio_id uuid, p_source text, p_payment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case p_source
    when 'charge_attempt' then exists (
      select 1 from public.payment_charge_attempts a
      where a.id = p_payment_id and a.studio_id = p_studio_id and a.status = 'succeeded'
        and nullif(a.stripe_payment_intent_id, '') is not null and a.charged_at is not null)
    when 'visit_external_payment' then exists (
      select 1 from public.visit_external_payments e
      where e.id = p_payment_id and e.studio_id = p_studio_id and e.state = 'confirmed' and e.voided_at is null)
    when 'settlement' then exists (
      select 1 from public.appointment_settlements t
      where t.id = p_payment_id and t.studio_id = p_studio_id and t.superseded_at is null
        and t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external', 'waived'))
    else false
  end;
$$;

-- The receipt as issued, from database rows only. Null when the payment is not this studio's.
create function public.payment_receipt_snapshot(p_studio_id uuid, p_source text, p_payment_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_appointment uuid; v_method text; v_amount integer; v_currency text; v_paid_at timestamptz;
  v_sale_kind text; v_sale_id uuid; v_settings uuid; v_subtotal integer; v_tax integer; v_tax_date date;
  v_tax_scope text := 'payment';
  v_bill_id uuid; v_bill_total integer; v_fee integer; v_client uuid; v_found boolean := false;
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
    -- A waiver whose fee was set to $0.00 keeps the booked fee it forgave in reference_fee_cents.
    select true, t.appointment_id, t.method, t.amount_cents, t.currency, t.recorded_at,
           'settlement', t.id, t.tax_settings_id, t.subtotal_cents, t.tax_cents, t.tax_date,
           case when t.method = 'waived' then coalesce(nullif(t.quoted_amount_cents, 0), t.reference_fee_cents, t.quoted_amount_cents) end
      into v_found, v_appointment, v_method, v_amount, v_currency, v_paid_at, v_sale_kind, v_sale_id, v_settings, v_subtotal, v_tax, v_tax_date,
           v_fee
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
    'fee_cents', v_fee,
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

-- The client's legal name as the studio records it today, on one line. Null when none is recorded.
create function public.payment_receipt_legal_name(p_studio_id uuid, p_client_id uuid) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select nullif(btrim(regexp_replace(concat_ws(' ', l.legal_given_name, l.legal_middle_name, l.legal_family_name), '\s+', ' ', 'g')), '')
  from public.client_legal_identities l
  where l.studio_id = p_studio_id and l.client_id = p_client_id;
$$;

-- What happened to the payment after issue, read live: the receipt itself never changes.
create function public.payment_receipt_current_state(p_studio_id uuid, p_source text, p_payment_id uuid) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case p_source
    when 'visit_external_payment' then (select case when e.voided_at is not null then 'voided' else 'current' end
      from public.visit_external_payments e where e.id = p_payment_id and e.studio_id = p_studio_id)
    when 'settlement' then (select case when t.superseded_at is not null then 'superseded' else 'current' end
      from public.appointment_settlements t where t.id = p_payment_id and t.studio_id = p_studio_id)
    else 'current'
  end;
$$;

-- Succeeded refunds of a studio-recorded payment, read live and shown after the frozen sale.
create function public.payment_receipt_refunds(p_studio_id uuid, p_source text, p_payment_id uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'amount_cents', r.amount_cents, 'reversed_tax_cents', r.reversed_tax_cents,
                                               'confirmed_at', r.confirmed_at, 'currency', r.currency) order by r.confirmed_at, r.id), '[]'::jsonb)
  from public.payment_refunds r
  where p_source = 'visit_external_payment' and r.studio_id = p_studio_id and r.external_payment_id = p_payment_id
    and r.status = 'succeeded' and r.confirmed_at is not null and r.amount_cents > 0;
$$;

-- Portal: one client's receiptable payments, newest first. Service_role only, after the app's portal ownership check.
create function public.list_client_payment_receipts(p_studio_id uuid, p_client_id uuid)
returns table (source text, payment_id uuid, method text, amount_cents integer, currency text, paid_at timestamptz, livemode boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  with visits as (
    select ap.id from public.appointments ap where ap.studio_id = p_studio_id and ap.client_id = p_client_id
  )
  select * from (
    select 'charge_attempt'::text, a.id, 'card'::text, a.amount_cents, a.currency, a.charged_at, a.stripe_livemode
    from public.payment_charge_attempts a
    where a.studio_id = p_studio_id and a.client_id = p_client_id and a.status = 'succeeded'
      and nullif(a.stripe_payment_intent_id, '') is not null and a.charged_at is not null
    union all
    select 'visit_external_payment', e.id, e.method, e.amount_cents, e.currency, coalesce(e.confirmed_at, e.recorded_at), null::boolean
    from public.visit_external_payments e
    where e.studio_id = p_studio_id and e.appointment_id in (select id from visits) and e.state = 'confirmed' and e.voided_at is null
    union all
    select 'settlement', t.id, t.method, case when t.method = 'waived' then 0 else t.amount_cents end, t.currency, t.recorded_at, null::boolean
    from public.appointment_settlements t
    where t.studio_id = p_studio_id and t.appointment_id in (select id from visits) and t.superseded_at is null
      and (t.method = 'waived' or (t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external') and t.amount_cents > 0))
  ) rows (source, payment_id, method, amount_cents, currency, paid_at, livemode)
  order by paid_at desc, payment_id desc
  limit 500;
$$;

-- Portal: the refunds of one client's own card charge, read live. Null when the charge is not that client's.
create function public.client_card_receipt_refunds(p_studio_id uuid, p_client_id uuid, p_attempt_id uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'currency', r.currency, 'amount_cents', r.amount_cents,
                                                             'status', r.status) order by r.id)
                         from public.payment_refunds r
                         where r.studio_id = p_studio_id and r.attempt_id = a.id and not r.legacy), '[]'::jsonb),
    'under_review', exists (select 1 from public.payment_refund_reviews v
                            where v.studio_id = p_studio_id and v.attempt_id = a.id and v.resolved_at is null))
  from public.payment_charge_attempts a
  where a.id = p_attempt_id and a.studio_id = p_studio_id and a.client_id = p_client_id;
$$;

-- The issuing core, shared by the owner and portal commands. Callers authorize first.
create function public.payment_receipt_issue_core(p_studio_id uuid, p_source text, p_payment_id uuid)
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
  insert into public.payment_receipts (studio_id, source, payment_id, receipt_number, snapshot, client_legal_name)
  values (p_studio_id, p_source, p_payment_id, v_number, v_snapshot,
          public.payment_receipt_legal_name(p_studio_id, (v_snapshot ->> 'client_id')::uuid))
  returning payment_receipts.issued_at into v_issued;
  return query select 'issued'::text, v_number, v_issued, v_snapshot,
    public.payment_receipt_current_state(p_studio_id, p_source, p_payment_id),
    public.payment_receipt_refunds(p_studio_id, p_source, p_payment_id);
end;
$$;

create function public.issue_payment_receipt(p_studio_id uuid, p_source text, p_payment_id uuid)
returns table (result text, receipt_number integer, issued_at timestamptz, snapshot jsonb, current_state text, refunds jsonb)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v record;
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    raise exception 'payment receipts: owner only' using errcode = '42501';
  end if;
  select * into v from public.payment_receipt_issue_core(p_studio_id, p_source, p_payment_id);
  -- A second statement, so it sees the row the core has just written.
  return query select v.result, v.receipt_number, v.issued_at,
    v.snapshot || jsonb_build_object('client_legal_name', (
      select r.client_legal_name from public.payment_receipts r
      where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id)),
    v.current_state, v.refunds;
end;
$$;

-- Portal: the app has already checked the portal session owns this client; SQL re-checks the payment is theirs.
create function public.issue_client_payment_receipt(p_studio_id uuid, p_client_id uuid, p_source text, p_payment_id uuid)
returns table (result text, receipt_number integer, issued_at timestamptz, snapshot jsonb, current_state text, refunds jsonb)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_client uuid;
begin
  if p_client_id is null then raise exception 'payment receipts: unknown client' using errcode = '22023'; end if;
  -- A card charge names its own client and may have no appointment (a freeform session).
  if p_source = 'charge_attempt' then
    select a.client_id into v_client from public.payment_charge_attempts a where a.id = p_payment_id and a.studio_id = p_studio_id;
  else
    select ap.client_id into v_client from public.appointments ap
    where ap.studio_id = p_studio_id and ap.id = case p_source
    when 'visit_external_payment' then (select e.appointment_id from public.visit_external_payments e where e.id = p_payment_id and e.studio_id = p_studio_id)
    when 'settlement' then (select t.appointment_id from public.appointment_settlements t where t.id = p_payment_id and t.studio_id = p_studio_id)
    end;
  end if;
  if v_client is distinct from p_client_id then
    return query select 'not_eligible'::text, null::integer, null::timestamptz, null::jsonb, null::text, null::jsonb; return;
  end if;
  return query select * from public.payment_receipt_issue_core(p_studio_id, p_source, p_payment_id);
end;
$$;

create function public.claim_payment_receipt_send(p_studio_id uuid, p_source text, p_payment_id uuid)
returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_status text;
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    raise exception 'payment receipts: owner only' using errcode = '42501';
  end if;
  select r.send_status into v_status from public.payment_receipts r
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id for update;
  if not found then return 'not_issued'; end if;
  if v_status = 'sent' then return 'already_sent'; end if;
  if v_status = 'sending' then return 'in_flight'; end if;
  update public.payment_receipts r
  set send_status = 'sending', send_claimed_at = now(), sent_at = null, send_failure_code = null
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id;
  return 'claimed';
end;
$$;

create function public.settle_payment_receipt_send(
  p_studio_id uuid, p_source text, p_payment_id uuid, p_outcome text, p_failure_code text
) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    raise exception 'payment receipts: owner only' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('sent', 'failed', 'released')
     or (p_outcome = 'failed') <> (p_failure_code is not null) then
    raise exception 'payment receipts: unknown send outcome' using errcode = '22023';
  end if;
  update public.payment_receipts r
  set send_status = case p_outcome when 'released' then null else p_outcome end,
      send_claimed_at = case p_outcome when 'released' then null else r.send_claimed_at end,
      sent_at = case p_outcome when 'sent' then now() else null end,
      send_failure_code = case p_outcome when 'failed' then p_failure_code else null end
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id and r.send_status = 'sending';
  return case when found then 'settled' else 'not_sending' end;
end;
$$;

revoke all privileges on function public.payment_receipts_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_receipt_eligible(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_receipt_snapshot(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_receipt_legal_name(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_receipt_current_state(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_receipt_issue_core(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_receipt_refunds(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.list_client_payment_receipts(uuid, uuid) from public, anon, authenticated;
revoke all privileges on function public.client_card_receipt_refunds(uuid, uuid, uuid) from public, anon, authenticated;
revoke all privileges on function public.issue_payment_receipt(uuid, text, uuid) from public, anon, service_role;
revoke all privileges on function public.issue_client_payment_receipt(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all privileges on function public.claim_payment_receipt_send(uuid, text, uuid) from public, anon, service_role;
revoke all privileges on function public.settle_payment_receipt_send(uuid, text, uuid, text, text) from public, anon, service_role;
grant execute on function public.issue_payment_receipt(uuid, text, uuid) to authenticated;
grant execute on function public.issue_client_payment_receipt(uuid, uuid, text, uuid) to service_role;
grant execute on function public.list_client_payment_receipts(uuid, uuid) to service_role;
grant execute on function public.client_card_receipt_refunds(uuid, uuid, uuid) to service_role;
grant execute on function public.claim_payment_receipt_send(uuid, text, uuid) to authenticated;
grant execute on function public.settle_payment_receipt_send(uuid, text, uuid, text, text) to authenticated;

commit;
