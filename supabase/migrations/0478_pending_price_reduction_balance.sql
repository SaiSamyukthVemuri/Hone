-- Treat a pending card price reduction as already reflected in the bill when calculating what remains collectable.
-- ORDER: apply this BEFORE the application change ships

begin;
set local lock_timeout = '5s';

do $$
begin
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
       where p.oid = pg_catalog.to_regprocedure('public.visit_payment_position(uuid,uuid)'))
     is distinct from '6068cf5eede045f01eca7b2cf172917d' then
    raise exception '0478: visit_payment_position does not match the reviewed 0394 predecessor';
  end if;
end;
$$;

create or replace function public.visit_payment_position(p_studio uuid, p_appointment uuid)
returns table (bill_id uuid, currency text, total_cents integer, confirmed_cents integer, pending_cents integer,
               card_cents integer, refunded_cents integer, outstanding_cents integer, review_open boolean, test_card_room_cents integer)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select b.id, b.currency, b.total_cents,
         x.confirmed, x.pending, c.live_card, r.refunded,
         -- outstanding_cents ("still to collect") counts REAL money only: cash, transfers (confirmed or pending) and LIVE card payments. A Stripe TEST payment never counts, in ANY studio.
         greatest(0, b.total_cents - x.confirmed - x.pending - c.live_card + d.reduced_real),
         exists (select 1 from public.payment_refund_reviews v where v.studio_id = p_studio and v.appointment_id = p_appointment and v.resolved_at is null),
         -- the room a new TEST card has: test money is judged by the older rule (a test card counts until the studio is live), so test lanes and trial studios cannot stack test charges past the bill
         greatest(0, b.total_cents - x.confirmed - x.pending - c.card + d.reduced)
    from public.visit_bills b
    cross join lateral (
      select coalesce(sum(e.amount_cents) filter (where e.state = 'confirmed'), 0)::integer as confirmed,
             coalesce(sum(e.amount_cents) filter (where e.state = 'pending_confirmation'), 0)::integer as pending
        from public.visit_external_payments e
       where e.studio_id = p_studio and e.appointment_id = p_appointment) x
    cross join lateral (
      select coalesce(sum(a.amount_cents), 0)::integer as card,
             coalesce(sum(a.amount_cents) filter (where a.stripe_livemode is true), 0)::integer as live_card
        from public.payment_charge_attempts a
       where a.studio_id = p_studio and a.appointment_id = p_appointment and a.charge_reason = 'session_payment'
         and a.visit_bill_id is not null and a.status in ('ready', 'pending_stripe', 'succeeded')
         and public.card_counts_toward_capacity(p_studio, a.stripe_livemode)) c
    -- Money returned: payment_refund_money (0393), the one definition, for every settled payment of the visit.
    cross join lateral (
      select coalesce(sum(m.succeeded_cents), 0)::integer as refunded
        from (select a2.id as aid, null::uuid as eid from public.payment_charge_attempts a2
               where a2.studio_id = p_studio and a2.appointment_id = p_appointment and a2.charge_reason = 'session_payment'
                 and a2.visit_bill_id is not null and a2.status = 'succeeded'
              union all
              select null::uuid, e2.id from public.visit_external_payments e2
               where e2.studio_id = p_studio and e2.appointment_id = p_appointment and e2.state = 'confirmed') pay
        cross join lateral public.payment_refund_money(pay.aid, pay.eid) m) r
    -- The request lowered the bill before the card refund settled. A failed refund restores the bill and stops counting here.
    cross join lateral (
      select coalesce(sum(pr.amount_cents), 0)::integer as reduced,
             coalesce(sum(pr.amount_cents) filter (where pr.attempt_id is null or pa.stripe_livemode is true), 0)::integer as reduced_real
        from public.payment_refunds pr
        left join public.payment_charge_attempts pa on pa.id = pr.attempt_id
       where pr.studio_id = p_studio and pr.appointment_id = p_appointment and pr.kind = 'price_reduction' and pr.status in ('pending_stripe', 'succeeded')
         -- a reduction on a card payment that does not count (see studio_has_gone_live) adds back nothing: the card itself was never subtracted
         and (pr.attempt_id is null or public.card_counts_toward_capacity(p_studio, pa.stripe_livemode))) d
   where b.studio_id = p_studio and b.appointment_id = p_appointment and b.superseded_at is null;
$$;

do $$
begin
  if (select pg_catalog.md5(p.prosrc) from pg_catalog.pg_proc p
       where p.oid = pg_catalog.to_regprocedure('public.visit_payment_position(uuid,uuid)'))
     is distinct from '10573ad78e9fdd9e7378b68e34e3c63e' then
    raise exception '0478: visit_payment_position does not match the reviewed replacement';
  end if;
  if has_function_privilege('anon', 'public.visit_payment_position(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.visit_payment_position(uuid,uuid)', 'execute')
     or has_function_privilege('service_role', 'public.visit_payment_position(uuid,uuid)', 'execute') then
    raise exception '0478: visit_payment_position must remain internal';
  end if;
end;
$$;

commit;
