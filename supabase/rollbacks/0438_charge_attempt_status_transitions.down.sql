begin;
set local lock_timeout = '5s';

drop trigger payment_charge_attempts_status_transition_guard on public.payment_charge_attempts;
drop function public.payment_charge_attempts_status_transition_guard();

commit;
