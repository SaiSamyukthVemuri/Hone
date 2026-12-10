-- DOWN for 0457. Drops the service-role read of one payment_refunds row. The webhook settlement of a pending card refund then defers (Stripe
-- retries the event) until 0457 is re-applied; the owner's "Check refund status" still settles it. No data is touched.

begin;

set local lock_timeout = '5s';

drop function if exists public.read_payment_refund_for_event(uuid, text);

commit;
