-- DOWN for 0456. Drops the service-role read of stuck pending card refunds. The stuck-refund sweep then reports read_failed (and alerts that it
-- cannot read) until 0456 is re-applied. No data is touched.

begin;

set local lock_timeout = '5s';

drop function if exists public.list_stuck_payment_refunds(timestamptz, integer);

commit;
