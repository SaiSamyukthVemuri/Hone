-- Rollback of 0562: drops the owner claim. The worker then has no owner mode; the test-inbox claim is unchanged.
begin;
set local lock_timeout = '5s';

drop function public.claim_hone_subscription_notice_for_owner();

commit;
