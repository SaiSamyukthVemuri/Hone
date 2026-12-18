-- Revert the booking application before rolling back. Preserve all setup evidence.
begin;
set local lock_timeout = '5s';
lock table public.first_visit_card_attempts in access exclusive mode;
do $$
begin
  if exists(select from public.first_visit_card_attempts) then
    raise exception 'preserve first-visit setup attempts and roll back the application only';
  end if;
end $$;
create or replace function public.booking_card_requirement_met(p_studio_id uuid, p_client_id uuid, p_hold_id uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_policy text;
  v_card boolean;
  v_authorized boolean;
begin
  select s.booking_card_policy into v_policy from public.studios s where s.id = p_studio_id;
  if v_policy is null or v_policy = 'disabled' then return true; end if;
  if p_hold_id is not null and not exists (
    select 1 from public.public_booking_holds h
     where h.id = p_hold_id and h.studio_id = p_studio_id and h.client_id = p_client_id
  ) then
    return false;
  end if;

  v_card := exists (
    select 1 from public.client_payment_methods m
     where m.studio_id = p_studio_id and m.client_id = p_client_id and m.status = 'active'
  );
  v_authorized := exists (
    select 1 from public.consent_form_templates t
     where t.studio_id = p_studio_id and t.is_live and t.status = 'active'
       and t.form_type = 'card_authorization'
       and (select s.template_version from public.client_consent_signatures s
             where s.studio_id = p_studio_id and s.client_id = p_client_id and s.template_id = t.id
             order by s.signed_at desc limit 1) = t.version
  );
  if v_policy = 'required' then return v_card and v_authorized; end if;
  return not v_card or v_authorized;
end;
$$;
create or replace function public.create_or_claim_stripe_customer_provisioning(
  p_client_id        uuid,
  p_studio_id        uuid,
  p_stripe_account_id text,
  p_stripe_livemode  boolean
) returns table (
  attempt_id                    uuid,
  out_status                    text,
  out_stripe_customer_id        text,
  out_idempotency_key           text,
  out_processing_claim_token    uuid,
  should_execute_stripe_call    boolean,
  already_provisioned           boolean
)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_existing public.stripe_customer_provisioning_attempts%rowtype;
  v_existing_cust text;
  v_new_id uuid;
  v_new_claim uuid;
  v_new_key text;
begin
  -- P0 v7 #8: payment-identity rule enforced in SQL.
  -- The card-required path requires a usable email on the client.
  -- Without this check, application code that bypasses
  -- find_or_create_client_for_booking_payment_strict could still
  -- provision a Stripe Customer against an email-less client and
  -- silently produce an uncontactable payment record.
  if not exists (
    select 1 from public.clients c
    where c.id = p_client_id
      and c.studio_id = p_studio_id
      and c.normalized_email is not null
  ) then
    raise exception 'client % does not belong to studio % or has no normalized_email (required for Stripe Customer provisioning)', p_client_id, p_studio_id
      using errcode = 'P0002';
  end if;

  select csc.stripe_customer_id into v_existing_cust
  from public.client_stripe_customers csc
  where csc.client_id = p_client_id
    and csc.studio_id = p_studio_id
    and csc.stripe_account_id = p_stripe_account_id
    and csc.stripe_livemode is not distinct from p_stripe_livemode;
  if found then
    return query
      select null::uuid, 'succeeded'::text, v_existing_cust, null::text,
             null::uuid, false, true;
    return;
  end if;

  -- Aliased + qualified to avoid output-column shadowing.
  select * into v_existing
  from public.stripe_customer_provisioning_attempts scpa
  where scpa.client_id = p_client_id
    and scpa.studio_id = p_studio_id
    and scpa.stripe_account_id = p_stripe_account_id
    and scpa.stripe_livemode is not distinct from p_stripe_livemode
    and scpa.status in ('pending', 'processing', 'succeeded')
  order by scpa.created_at desc
  limit 1
  for update;

  if found then
    if v_existing.status in ('succeeded', 'processing') then
      return query
        select v_existing.id, v_existing.status, v_existing.stripe_customer_id,
               v_existing.idempotency_key, v_existing.processing_claim_token,
               false, false;
      return;
    end if;
    if v_existing.processing_claim_token is not null
       and v_existing.processing_started_at > now() - interval '5 minutes' then
      return query
        select v_existing.id, v_existing.status, v_existing.stripe_customer_id,
               v_existing.idempotency_key, v_existing.processing_claim_token,
               false, false;
      return;
    end if;
    -- Stale-claim takeover: same idempotency key, fresh claim
    -- token. See identical pattern in account provisioning above.
    v_new_claim := gen_random_uuid();
    update public.stripe_customer_provisioning_attempts scpa
       set processing_claim_token = v_new_claim,
           processing_started_at = now(),
           updated_at = now()
     where scpa.id = v_existing.id;
    return query
      select v_existing.id, v_existing.status, v_existing.stripe_customer_id,
             v_existing.idempotency_key, v_new_claim, true, false;
    return;
  end if;

  v_new_id := gen_random_uuid();
  v_new_claim := gen_random_uuid();
  v_new_key := 'cust_' || p_client_id::text || '_' || gen_random_uuid()::text;

  insert into public.stripe_customer_provisioning_attempts (
    id, client_id, studio_id, stripe_account_id, stripe_livemode,
    status, idempotency_key,
    processing_started_at, processing_claim_token, created_at, updated_at
  ) values (
    v_new_id, p_client_id, p_studio_id, p_stripe_account_id, p_stripe_livemode,
    'pending', v_new_key,
    now(), v_new_claim, now(), now()
  );

  return query
    select v_new_id, 'pending'::text, null::text, v_new_key,
           v_new_claim, true, false;
end;
$$;
drop function public.claim_first_visit_stripe_customer(uuid,uuid,uuid,text,boolean);
drop function public.reserve_first_visit_card(uuid,uuid,uuid,uuid,text,boolean,uuid,text);
drop function public.first_visit_card_scope(uuid,uuid,uuid,uuid,text,boolean);
drop function public.current_first_visit_card_signature(uuid,uuid);
drop table public.first_visit_card_attempts;
commit;
