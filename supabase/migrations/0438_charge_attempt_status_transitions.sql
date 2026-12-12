-- 0438 (HON-167, launch readiness B5). payment_charge_attempts.status moves forward only:
--   ready          -> pending_stripe | succeeded | failed | cancelled | blocked
--   pending_stripe -> succeeded | failed
-- succeeded, failed, cancelled and blocked are terminal. These are exactly the moves made today by the
-- claim RPC (0187), the runner's outcome writes, the provider reconciliation (0187, 0239/0240), the
-- settled-outside-Hone retire (0187), cancel_split_card_attempt (0394) and the manual-fee cancel. A failed
-- or cancelled attempt can never come back to life, so it can never be claimed and sent again, and a
-- succeeded one is never rewritten failed. refund_status keeps its own lifecycle and is not touched.
-- EXISTING ROWS: a trigger judges only future updates, so no existing row can violate it (no NOT VALID needed).

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.payment_charge_attempts') is null then
    raise exception '0438: the table this migration guards is missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.payment_charge_attempts_status_transition_guard()') is not null then
    raise exception '0438: the guard this migration creates already exists' using errcode = 'check_violation';
  end if;
end;
$$;

create function public.payment_charge_attempts_status_transition_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if new.status is distinct from old.status
     and not ((old.status = 'ready' and new.status in ('pending_stripe', 'succeeded', 'failed', 'cancelled', 'blocked'))
           or (old.status = 'pending_stripe' and new.status in ('succeeded', 'failed'))) then
    raise exception 'payment_charge_attempts: status cannot move from % to %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.payment_charge_attempts_status_transition_guard() from public, anon, authenticated, service_role;
create trigger payment_charge_attempts_status_transition_guard before update on public.payment_charge_attempts
  for each row execute function public.payment_charge_attempts_status_transition_guard();

commit;
