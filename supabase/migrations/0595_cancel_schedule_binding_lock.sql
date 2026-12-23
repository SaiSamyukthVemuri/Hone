-- 0595: record_hone_cancel_schedule checks which subscription a purchase holds and only then waits for the row. A restart that
-- replaced the subscription in between left the ended subscription's end date on the new one. The check now takes the row
-- lock itself, so after a wait it reads the row again and refuses. Same signature, same grants, no data change.
-- ORDER: safe before or after the application change; the application calls it as before.
-- Proved in tests/db/cancel-schedule-lock-0595.db.test.ts.
begin;
set local lock_timeout = '5s';

create or replace function public.record_hone_cancel_schedule(p_subscription text, p_customer text, p_attempt uuid, p_user uuid,
  p_cancel_at timestamptz, p_event_at timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.hone_signup_attempts where id=p_attempt and user_id=p_user and subscription_id=p_subscription
    and customer_id=p_customer and state='paid' for update;
  if not found then return false; end if;
  return public.hone_set_cancel_schedule(p_attempt, p_cancel_at, p_event_at);
end $$;

commit;
