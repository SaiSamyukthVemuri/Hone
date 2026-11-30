-- 0404 DOWN: restore the 0103 four-argument complete_stripe_account_provisioning and drop the five-argument one.
-- ORDER MATTERS. The application that passes the platform (#1821) calls the five-argument function; without it that bind fails. Roll the
-- APPLICATION back first (the legacy app calls four arguments and works against either function), then run this file.
-- Platforms already recorded stay recorded (0402's column is untouched); only the binding function changes back.
begin;
set local lock_timeout = '5s';

drop function if exists public.complete_stripe_account_provisioning(uuid, uuid, text, boolean, text);

create function public.complete_stripe_account_provisioning(
  p_attempt_id          uuid,
  p_claim_token         uuid,
  p_stripe_account_id   text,
  p_stripe_livemode     boolean
) returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_studio_id uuid;
  v_attempt_mode boolean;
  v_existing_settings public.studio_payment_settings%rowtype;
begin
  if nullif(trim(coalesce(p_stripe_account_id, '')), '') is null
     or p_stripe_livemode is null then
    raise exception 'p_stripe_account_id and p_stripe_livemode must be supplied (non-blank)'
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

  if v_attempt_mode is not null
     and v_attempt_mode is distinct from p_stripe_livemode then
    raise exception 'attempt % was opened for mode %, cannot be completed as mode %', p_attempt_id, v_attempt_mode, p_stripe_livemode
      using errcode = 'P0002';
  end if;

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
  end if;

  update public.stripe_account_provisioning_attempts spa
     set status                 = 'succeeded',
         stripe_account_id      = p_stripe_account_id,
         stripe_livemode        = p_stripe_livemode,
         processing_claim_token = null,
         terminal_at            = now(),
         updated_at             = now()
   where spa.id = p_attempt_id;

  insert into public.studio_payment_settings
    (studio_id, stripe_account_id, stripe_livemode, created_at, updated_at)
  values (v_studio_id, p_stripe_account_id, p_stripe_livemode, now(), now())
  on conflict on constraint studio_payment_settings_studio_mode_uniq do update set
    stripe_account_id = excluded.stripe_account_id,
    stripe_livemode   = excluded.stripe_livemode,
    updated_at        = now()
    where public.studio_payment_settings.stripe_account_id is null;
end;
$$;

revoke execute on function public.complete_stripe_account_provisioning(uuid, uuid, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.complete_stripe_account_provisioning(uuid, uuid, text, boolean)
  to service_role;

commit;
