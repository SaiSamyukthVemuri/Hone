-- ORDER: apply this BEFORE the application change ships. The signed refund handler requires read_payment_refund_for_event.
-- HON-122: the signed Stripe webhook settles Hone's own pending partial card refund (lib/billing/payment-refund-event-settle.ts). To do that it
-- must first read the payment_refunds row the event names. It cannot read the table directly: 0393 grants payment_refunds to authenticated
-- (owner RLS) only, and service_role holds nothing on it, because the row carries the owner's free-text reason.
--
-- WHAT IT DOES: adds ONE read-only SECURITY DEFINER function, read_payment_refund_for_event(refund_id, stripe_refund_id), returning at most the one
-- payment_refunds row with that id when refund_id is given, otherwise the one with that Stripe refund id (unique where set, 0393). It returns ids,
-- money, status and provenance only, never reason or any other free text. It does not filter on status, source or legacy: the caller refuses a
-- row that is not this payment's Hone refund, and needs to see it to do so. It writes nothing.
-- EXECUTE is revoked from public, anon, authenticated and service_role by name, then granted to service_role only.
-- No table, policy or table grant changes.
--
-- Rollback: supabase/rollbacks/0457_payment_refund_event_read.down.sql.

begin;

set local lock_timeout = '5s';

do $guard$
begin
  if pg_catalog.to_regclass('public.payment_refunds') is null then
    raise exception '0457 refuses to run: public.payment_refunds is missing';
  end if;
  if pg_catalog.to_regprocedure('public.read_payment_refund_for_event(uuid, text)') is not null then
    raise exception '0457 refuses to run: public.read_payment_refund_for_event already exists';
  end if;
end
$guard$;

create function public.read_payment_refund_for_event(p_refund_id uuid, p_stripe_refund_id text)
returns table (
  id uuid,
  studio_id uuid,
  attempt_id uuid,
  amount_cents integer,
  currency text,
  status text,
  source text,
  legacy boolean,
  stripe_refund_id text
)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select r.id, r.studio_id, r.attempt_id, r.amount_cents, r.currency, r.status, r.source, r.legacy, r.stripe_refund_id
    from public.payment_refunds r
   where case when p_refund_id is not null then r.id = p_refund_id
              else p_stripe_refund_id is not null and r.stripe_refund_id = p_stripe_refund_id end
   limit 1;
$$;

revoke all privileges on function public.read_payment_refund_for_event(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.read_payment_refund_for_event(uuid, text) to service_role;

do $after$
begin
  if pg_catalog.has_function_privilege('anon', 'public.read_payment_refund_for_event(uuid,text)', 'execute')
     or pg_catalog.has_function_privilege('authenticated', 'public.read_payment_refund_for_event(uuid,text)', 'execute') then
    raise exception '0457 refuses to commit: anon or authenticated can execute read_payment_refund_for_event';
  end if;
  if not pg_catalog.has_function_privilege('service_role', 'public.read_payment_refund_for_event(uuid,text)', 'execute') then
    raise exception '0457 refuses to commit: service_role cannot execute read_payment_refund_for_event';
  end if;
end
$after$;

commit;
