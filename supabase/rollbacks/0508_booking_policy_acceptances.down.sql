-- Rollback of 0508. Drops the booking policy acceptance records, the confirm-with-policy command and the immutability
-- trigger function. confirm_public_booking_hold (0470) is not touched by 0508, so nothing is restored.
-- Dropping the table destroys acceptance evidence, so this refuses while any record exists: preserve them first.
-- The application must stop calling confirm_public_booking_hold_with_policy before this runs.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.booking_policy_acceptances) then
    raise exception '0508 rollback: booking policy acceptances exist; preserve them first' using errcode = '55000';
  end if;
end;
$$;

drop function public.confirm_public_booking_hold_with_policy(uuid, uuid, text, text, text, text, boolean, text, text, text, text);
drop table public.booking_policy_acceptances;
drop function public.booking_policy_acceptances_immutable();

commit;
