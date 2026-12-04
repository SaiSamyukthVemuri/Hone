-- ===========================================================================
-- 0404: bind the connected account AND its owning platform in ONE statement (#1821 / HON-90, Codex P2 u7OT)
-- ===========================================================================
--
-- 0402 added studio_payment_settings.stripe_platform. #1821 wrote it in a SECOND statement after complete_stripe_account_provisioning, so a
-- crash or a failed write between the two left an account bound with a NULL owner. The application reads "bound with NULL" as CA-owned (that
-- is what every pre-#1821 binding is), so a US account in that window would route to the CA platform. This migration removes the window:
--
--   complete_stripe_account_provisioning(p_attempt_id, p_claim_token, p_stripe_account_id, p_stripe_livemode, p_stripe_platform default null)
--
--   * the INSERT ... ON CONFLICT that binds the account sets stripe_account_id AND stripe_platform together, in the function's transaction.
--   * p_stripe_platform is 'CA', 'US' or NULL. Anything else raises 22023 before any write.
--   * NULL / omitted is the LEGACY call shape (the deployed pre-#1821 application passes four arguments and only ever used the CA platform):
--     a new binding then records 'CA'. So once this migration is applied no new NULL binding can exist, even before #1821 deploys.
--   * an already-bound row (same account, same mode): a NULL platform is FILLED IN (explicit value, else 'CA'); the same platform, or a NULL
--     argument, is a no-op that never overrides a recorded owner; an explicit DIFFERENT platform is REFUSED (P0002) and nothing changes.
--     A different account is still refused exactly as in 0103.
--
-- OVERLOAD: the four-argument function is DROPPED and the five-argument one created with a default. `create or replace` with a new argument
-- list would leave BOTH, and a four-named-argument PostgREST call matches both (PGRST203, ambiguous), breaking the legacy app at the moment
-- this applies. With one function, a four-argument call resolves to it with the default.
--
-- GRANTS (CLAUDE.md §5): the existing EXECUTE set is service_role only. A newly created function gets Supabase's default privileges
-- (anon, authenticated and service_role), so every role is revoked BY NAME, then service_role alone is granted.
--
-- The body is the 0103 body plus the platform handling. 0103, 0402 and the table are not edited.
-- ROLLBACK: supabase/rollbacks/0404_complete_stripe_account_provisioning_records_platform.down.sql restores the 0103 four-argument function.
-- ORDER: apply 0404 BEFORE deploying the application that passes the platform; roll the application back before running the down file.
-- ===========================================================================
begin;
set local lock_timeout = '5s';

drop function if exists public.complete_stripe_account_provisioning(uuid, uuid, text, boolean);

create function public.complete_stripe_account_provisioning(
  p_attempt_id          uuid,
  p_claim_token         uuid,
  p_stripe_account_id   text,
  p_stripe_livemode     boolean,
  p_stripe_platform     text default null
) returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_studio_id uuid;
  v_attempt_mode boolean;
  v_existing_settings public.studio_payment_settings%rowtype;
begin
  -- Reject blank-string Stripe Account IDs in addition to NULL (a blank
  -- string would corrupt the studio's configured binding).
  if nullif(trim(coalesce(p_stripe_account_id, '')), '') is null
     or p_stripe_livemode is null then
    raise exception 'p_stripe_account_id and p_stripe_livemode must be supplied (non-blank)'
      using errcode = '22023';
  end if;

  -- 0404: the owner is CA, US, or unspecified (the legacy call shape). Nothing else is guessed.
  if p_stripe_platform is not null and p_stripe_platform not in ('CA', 'US') then
    raise exception 'p_stripe_platform must be CA or US when supplied'
      using errcode = '22023';
  end if;

  select spa.studio_id, spa.stripe_livemode
    into v_studio_id, v_attempt_mode
  from public.stripe_account_provisioning_attempts spa
  where spa.id = p_attempt_id
    and spa.processing_claim_token is not distinct from p_claim_token
    and spa.status in ('pending', 'processing')
  for update;
  if not found then
    raise exception 'account provisioning claim mismatch or terminal'
      using errcode = 'P0002';
  end if;

  -- The attempt's stamped mode must match the completion's mode.
  if v_attempt_mode is not null
     and v_attempt_mode is distinct from p_stripe_livemode then
    raise exception 'attempt % was opened for mode %, cannot be completed as mode %', p_attempt_id, v_attempt_mode, p_stripe_livemode
      using errcode = 'P0002';
  end if;

  -- 0103: lock the (possible) existing SAME-MODE settings row. If a binding
  -- already exists for this mode and disagrees with the Stripe result, ABORT
  -- and roll back — we never silently swap an established binding. The other
  -- mode's row is deliberately not consulted.
  select * into v_existing_settings
  from public.studio_payment_settings sps
  where sps.studio_id = v_studio_id
    and sps.stripe_livemode = p_stripe_livemode
  for update;
  if found
     and v_existing_settings.stripe_account_id is not null then
    if v_existing_settings.stripe_account_id is distinct from p_stripe_account_id then
      raise exception
        'studio % already bound to (%, livemode=%); refusing to complete provisioning as (%, livemode=%)',
        v_studio_id,
        v_existing_settings.stripe_account_id, v_existing_settings.stripe_livemode,
        p_stripe_account_id, p_stripe_livemode
        using errcode = 'P0002';
    end if;
    -- 0404: the SAME account is already bound. A recorded owner is never changed by a different explicit owner.
    if v_existing_settings.stripe_platform is not null
       and p_stripe_platform is not null
       and v_existing_settings.stripe_platform is distinct from p_stripe_platform then
      raise exception
        'studio % account is already recorded as owned by %; refusing to record it as owned by %',
        v_studio_id, v_existing_settings.stripe_platform, p_stripe_platform
        using errcode = 'P0002';
    end if;
  end if;

  -- Safe to flip the attempt to succeeded now.
  update public.stripe_account_provisioning_attempts spa
     set status                 = 'succeeded',
         stripe_account_id      = p_stripe_account_id,
         stripe_livemode        = p_stripe_livemode,
         processing_claim_token = null,
         terminal_at            = now(),
         updated_at             = now()
   where spa.id = p_attempt_id;

  -- Establish or confirm the CURRENT-MODE binding AND its owner in this one statement. Conflict target is the 0103 per-(studio, mode)
  -- unique, so this insert can only ever touch this mode's row. A new binding with no stated owner is the legacy caller: CA.
  -- The update branch runs for a row with no account (a placeholder) or for the SAME account whose owner is still NULL (self-healing); a
  -- recorded owner is never overwritten (an explicit different owner was refused above).
  insert into public.studio_payment_settings
    (studio_id, stripe_account_id, stripe_livemode, stripe_platform, created_at, updated_at)
  values (v_studio_id, p_stripe_account_id, p_stripe_livemode, coalesce(p_stripe_platform, 'CA'), now(), now())
  on conflict on constraint studio_payment_settings_studio_mode_uniq do update set
    stripe_account_id = excluded.stripe_account_id,
    stripe_livemode   = excluded.stripe_livemode,
    stripe_platform   = excluded.stripe_platform,
    updated_at        = now()
    where public.studio_payment_settings.stripe_account_id is null
       or (public.studio_payment_settings.stripe_account_id = excluded.stripe_account_id
           and public.studio_payment_settings.stripe_platform is null);
end;
$$;

revoke execute on function public.complete_stripe_account_provisioning(uuid, uuid, text, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.complete_stripe_account_provisioning(uuid, uuid, text, boolean, text)
  to service_role;

commit;
