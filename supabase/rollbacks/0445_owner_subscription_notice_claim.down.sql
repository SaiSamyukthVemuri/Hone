begin;
set local lock_timeout = '5s';
drop function if exists public.claim_hone_owner_subscription_notice();
commit;
