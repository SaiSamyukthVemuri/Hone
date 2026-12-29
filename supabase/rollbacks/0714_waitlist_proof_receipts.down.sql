-- Roll the application back first. Dropping replay receipts leaves existing
-- 0192 challenges and verified capabilities intact.
begin;
set local lock_timeout = '5s';
drop function public.begin_waitlist_invitation_proof_once(text, integer, uuid);
drop table waitlist_proof_internal.receipts;
drop schema waitlist_proof_internal;
commit;
