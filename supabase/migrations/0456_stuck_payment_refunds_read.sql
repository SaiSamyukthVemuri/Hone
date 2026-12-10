-- HON-123: a split-visit partial card refund is written pending_stripe BEFORE its Stripe call (request_payment_refund, 0394). If the request dies
-- before or during that call, the row stays pending_stripe: no webhook ever arrives for a refund Stripe never created, and its amount stays reserved.
-- The daily stuck-fee cron now also alerts on these rows (lib/billing/stuck-refund-sweep.ts). It cannot read payment_refunds directly: 0393 grants
-- the table to authenticated (owner RLS) only, and service_role holds nothing on it.
--
-- WHAT IT DOES: adds ONE read-only SECURITY DEFINER function, list_stuck_payment_refunds(requested_before, limit), returning the card refunds still
-- pending_stripe that were requested before the cutoff, oldest first, legacy mirror rows of a whole-payment refund included (marked legacy). It returns ids, money and timestamps only, never reason or any other free text.
-- It writes nothing. EXECUTE is revoked from public, anon, authenticated and service_role by name, then granted to service_role only.
-- No table, policy or table grant changes.
--
-- Rollback: supabase/rollbacks/0456_stuck_payment_refunds_read.down.sql.

begin;

set local lock_timeout = '5s';

do $guard$
begin
  if pg_catalog.to_regclass('public.payment_refunds') is null then
    raise exception '0456 refuses to run: public.payment_refunds is missing';
  end if;
  if pg_catalog.to_regprocedure('public.list_stuck_payment_refunds(timestamptz, integer)') is not null then
    raise exception '0456 refuses to run: public.list_stuck_payment_refunds already exists';
  end if;
end
$guard$;

create function public.list_stuck_payment_refunds(p_requested_before timestamptz, p_limit integer)
returns table (
  id uuid,
  studio_id uuid,
  appointment_id uuid,
  attempt_id uuid,
  amount_cents integer,
  currency text,
  stripe_refund_id text,
  legacy boolean,
  requested_at timestamptz
)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select r.id, r.studio_id, r.appointment_id, r.attempt_id, r.amount_cents, r.currency, r.stripe_refund_id, r.legacy, r.requested_at
    from public.payment_refunds r
   where r.status = 'pending_stripe'
     and r.attempt_id is not null
     and p_requested_before is not null
     and r.requested_at < p_requested_before
   order by r.requested_at, r.id
   limit least(greatest(coalesce(p_limit, 0), 0), 1000);
$$;

revoke all privileges on function public.list_stuck_payment_refunds(timestamptz, integer) from public, anon, authenticated, service_role;
grant execute on function public.list_stuck_payment_refunds(timestamptz, integer) to service_role;

do $after$
begin
  if pg_catalog.has_function_privilege('anon', 'public.list_stuck_payment_refunds(timestamptz,integer)', 'execute')
     or pg_catalog.has_function_privilege('authenticated', 'public.list_stuck_payment_refunds(timestamptz,integer)', 'execute') then
    raise exception '0456 refuses to commit: anon or authenticated can execute list_stuck_payment_refunds';
  end if;
  if not pg_catalog.has_function_privilege('service_role', 'public.list_stuck_payment_refunds(timestamptz,integer)', 'execute') then
    raise exception '0456 refuses to commit: service_role cannot execute list_stuck_payment_refunds';
  end if;
end
$after$;

commit;
