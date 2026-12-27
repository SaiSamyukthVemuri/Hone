-- #1878 review (Codex P2 on the checkout action): a request that claimed the checkout generation and then failed (price retrieval, session
-- creation or binding) left the owner's immediate retry with NO generation and no session for the rest of the two-minute lease.
--
-- This hands the lease back. It is additive (a new function; 0387's claim function is unchanged) and deliberately narrow:
--   * only the caller that holds THAT generation can release it (p_generation must equal the attempt's current checkout_generation, so a
--     later claim by another request is never cleared);
--   * only while the attempt is open and no session is bound (a bound session needs no lease);
--   * it clears only the lease clock. The generation counter is NOT rolled back: the next claim still gets generation+1, so a Stripe request
--     key is never reused with different parameters. A session Stripe may already have created is found by lookup on the retry, as for a crash.
begin;
set local lock_timeout = '5s';

create function public.release_hone_checkout_generation(p_attempt uuid, p_user uuid, p_generation integer)
returns boolean language sql security definer set search_path = '' as $$
  with released as (
    update public.hone_signup_attempts set checkout_claimed_at = null, last_activity_at = now()
    where id = p_attempt and user_id = p_user and state = 'open' and session_id is null
      and checkout_generation = p_generation and checkout_claimed_at is not null
    returning id)
  select exists(select 1 from released);
$$;

revoke all on function public.release_hone_checkout_generation(uuid,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.release_hone_checkout_generation(uuid,uuid,integer) to service_role;

commit;
