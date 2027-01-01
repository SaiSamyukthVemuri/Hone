-- Rollback of 0595: the cancellation schedule's binding check of 0430, without the row lock.
begin;
set local lock_timeout = '5s';

create or replace function public.record_hone_cancel_schedule(p_subscription text, p_customer text, p_attempt uuid, p_user uuid,
  p_cancel_at timestamptz, p_event_at timestamptz)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.hone_signup_attempts where id=p_attempt and user_id=p_user and subscription_id=p_subscription
    and customer_id=p_customer and state='paid';
  if not found then return false; end if;
  return public.hone_set_cancel_schedule(p_attempt, p_cancel_at, p_event_at);
end $$;

commit;
