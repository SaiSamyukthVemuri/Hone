-- ORDER: apply this BEFORE the application change ships
-- 0585 (client portal, Sam, 21 Dec 2026): a client sees what they paid and what is left on a visit that is only part paid.
--
--   list_client_part_paid_visits(studio, client)   service_role only, for the client portal after the app's portal session
--                                                  check. Read-only. That one client's completed visits where some money
--                                                  is recorded and a balance is left.
--
-- MONEY. The rules are the ones the owner's screens use (visit_payment_position in 0394 and settlementCoverage):
--   * paid is total minus owed, and only CONFIRMED money lowers owed: confirmed cash and transfers, and LIVE card
--     payments Stripe reported as succeeded. A Stripe test payment never counts.
--   * a transfer nobody has confirmed is returned as unconfirmed_cents. It never lowers owed.
--   * a price reduction lowered the bill, so the money handed back for it is added back to owed. Any other refund is
--     returned as returned_cents.
--   * a bill that collects the balance of an earlier recorded payment (visit_bills.opening_settlement_id, a later migration)
--     names that payment: it is added to the total and to paid, so the client sees the whole visit. The column is read through
--     to_jsonb, so a database without it reads as no earlier payment.
--   * tax is only what was recorded with the sale, never today's tax settings.
--   * when the amounts are not final (a card payment or refund still in progress, a Stripe refund waiting for the owner,
--     mixed currencies, or recorded tax that cannot be read) amounts_known is false and every amount is null.
--
-- WHO. Nothing is returned for a client of another studio, an archived client, or a studio whose client portal is off
-- (client_portal_enabled false, or a studio that manages appointments itself). Those two columns are read through
-- to_jsonb because they are not on every database this runs on: a missing column means the portal is not switched off.
-- This function reads the switches and never changes them. EXECUTE is revoked from public, anon and authenticated.
begin;
set local lock_timeout = '5s';

create function public.list_client_part_paid_visits(p_studio_id uuid, p_client_id uuid)
returns table (
  appointment_id uuid, starts_at timestamptz, service_name text, currency text, amounts_known boolean,
  total_cents integer, owed_cents integer, returned_cents integer, unconfirmed_cents integer
)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  with visits as (
    select ap.id, ap.starts_at, sv.name as service_name, j.payment_currency as studio_currency
    from public.studios st
    join public.clients c on c.id = p_client_id and c.studio_id = st.id and c.archived_at is null
    join public.appointments ap on ap.studio_id = st.id and ap.client_id = c.id and ap.status = 'completed'
    left join public.services sv on sv.id = ap.service_id and sv.studio_id = st.id
    left join public.studio_payment_jurisdictions j on j.studio_id = st.id
    where st.id = p_studio_id
      and coalesce((to_jsonb(st) ->> 'client_portal_enabled')::boolean, true)
      and not coalesce((to_jsonb(st) ->> 'studio_managed_appointments')::boolean, false)
  ),
  billed as (
    select v.id, v.starts_at, v.service_name, b.currency, b.total_cents + opening.paid as total_cents,
           b.total_cents - ext.confirmed - card.paid + refund.reduced as owed,
           greatest(0, refund.returned - refund.reduced) as returned,
           ext.pending as unconfirmed,
           ext.confirmed + card.paid + opening.paid as received,
           ext.confirmed + card.paid + opening.paid - refund.returned as kept,
           not (card.in_progress or card.other_currency or ext.other_currency or refund.in_progress or refund.under_review
                or coalesce(v.studio_currency <> b.currency, false)) as known,
           card.in_progress
    from visits v
    join public.visit_bills b on b.studio_id = p_studio_id and b.appointment_id = v.id and b.superseded_at is null
    cross join lateral (
      select coalesce((select t.amount_cents from public.appointment_settlements t
                       where t.studio_id = p_studio_id and t.id = (to_jsonb(b) ->> 'opening_settlement_id')::uuid), 0) as paid) opening
    cross join lateral (
      select coalesce(sum(e.amount_cents) filter (where e.state = 'confirmed'), 0)::integer as confirmed,
             coalesce(sum(e.amount_cents) filter (where e.state = 'pending_confirmation'), 0)::integer as pending,
             coalesce(bool_or(e.currency <> b.currency) filter (where e.state <> 'voided'), false) as other_currency
      from public.visit_external_payments e
      where e.studio_id = p_studio_id and e.appointment_id = v.id) ext
    cross join lateral (
      select coalesce(sum(a.amount_cents) filter (where a.status = 'succeeded'), 0)::integer as paid,
             coalesce(bool_or(a.status = 'pending_stripe'), false) as in_progress,
             coalesce(bool_or(a.currency is distinct from b.currency), false) as other_currency
      from public.payment_charge_attempts a
      where a.studio_id = p_studio_id and a.appointment_id = v.id and a.charge_reason = 'session_payment'
        and a.visit_bill_id is not null and a.stripe_livemode is true and a.status in ('pending_stripe', 'succeeded')) card
    cross join lateral (
      select coalesce(sum(m.succeeded_cents), 0)::integer as returned,
             coalesce(bool_or(m.reserved_cents > 0), false) as in_progress,
             (select coalesce(sum(r.amount_cents), 0)::integer
              from public.payment_refunds r
              left join public.payment_charge_attempts ra on ra.id = r.attempt_id
              where r.studio_id = p_studio_id and r.appointment_id = v.id and r.kind = 'price_reduction'
                and r.status = 'succeeded' and (r.attempt_id is null or ra.stripe_livemode is true)) as reduced,
             exists (select 1 from public.payment_refund_reviews q
                     where q.studio_id = p_studio_id and q.appointment_id = v.id and q.resolved_at is null) as under_review
      from (select a.id as attempt, null::uuid as external from public.payment_charge_attempts a
            where a.studio_id = p_studio_id and a.appointment_id = v.id and a.charge_reason = 'session_payment'
              and a.visit_bill_id is not null and a.stripe_livemode is true and a.status = 'succeeded'
            union all
            select null::uuid, e.id from public.visit_external_payments e
            where e.studio_id = p_studio_id and e.appointment_id = v.id and e.state = 'confirmed') pay
      cross join lateral public.payment_refund_money(pay.attempt, pay.external) m) refund
  ),
  -- One recorded outcome for the whole visit, collected for less than the fee. A visit that also has a card payment is
  -- left out: which of the two the balance belongs to is the owner's to settle. A card payment refunded in full holds no
  -- money, so it does not count here; one refunded in part, or whose refund has not finished, still does.
  settled as (
    select v.id, v.starts_at, v.service_name, t.currency,
           t.quoted_amount_cents + tax.cents as total_cents,
           t.quoted_amount_cents + tax.cents - t.amount_cents as owed,
           not (tax.unreadable or coalesce(v.studio_currency <> t.currency, false)) as known
    from visits v
    join public.appointment_settlements t on t.studio_id = p_studio_id and t.appointment_id = v.id and t.superseded_at is null
    cross join lateral (
      select coalesce(sum(round(t.quoted_amount_cents::numeric * l.rate_milli_pct / 100000)), 0)::integer as cents,
             (count(*) = 0 and coalesce(t.tax_cents, 0) > 0) as unreadable
      from public.sale_tax_lines l
      where l.studio_id = p_studio_id and l.sale_kind = 'settlement' and l.sale_id = t.id) tax
    where t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external')
      and t.amount_cents > 0 and t.quoted_amount_cents is not null
      and coalesce(t.subtotal_cents, t.amount_cents) < t.quoted_amount_cents
      and not exists (select 1 from public.visit_bills b
                      where b.studio_id = p_studio_id and b.appointment_id = v.id and b.superseded_at is null)
      and not exists (select 1 from public.payment_charge_attempts a
                      where a.studio_id = p_studio_id and a.appointment_id = v.id and a.charge_reason = 'session_payment'
                        and a.stripe_livemode is true and a.status in ('pending_stripe', 'succeeded')
                        and not (a.status = 'succeeded' and a.refund_status is not distinct from 'succeeded'
                                 and coalesce(a.stripe_refund_status, 'succeeded') = 'succeeded'
                                 and coalesce(a.refund_amount_cents, 0) >= a.amount_cents))
  ),
  shown as (
    select id, starts_at, service_name, currency, known, total_cents, owed, returned, unconfirmed
    from billed
    where case when known then owed > 0 and (kept > 0 or unconfirmed > 0)
               else in_progress or received > 0 or unconfirmed > 0 end
    union all
    select id, starts_at, service_name, currency, known, total_cents, owed, 0, 0
    from settled
    where not known or owed > 0
  )
  select s.id, s.starts_at, s.service_name, s.currency, s.known,
         case when s.known then s.total_cents end, case when s.known then s.owed end,
         case when s.known then s.returned end, case when s.known then s.unconfirmed end
  from shown s
  order by s.starts_at desc, s.id
  limit 100;
$$;

revoke all privileges on function public.list_client_part_paid_visits(uuid, uuid) from public, anon, authenticated;
grant execute on function public.list_client_part_paid_visits(uuid, uuid) to service_role;

commit;
