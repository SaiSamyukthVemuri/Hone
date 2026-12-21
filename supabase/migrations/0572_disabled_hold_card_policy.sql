-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(prosrc) from pg_proc where oid=to_regprocedure('public.booking_card_requirement_met(uuid,uuid,uuid)')) is distinct from '9f8b944580cf585e524bdf5735d58f11' then
    raise exception 'unexpected first visit card policy predecessor';
  end if;
end $$;

create or replace function public.booking_card_requirement_met(p_studio_id uuid,p_client_id uuid,p_hold_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_policy text; v_isolated boolean; v_attempt boolean;
begin
  -- 0471 passes null during finalization. 0470 allows one open hold per client.
  if p_hold_id is null then
    select h.id into p_hold_id from public.public_booking_holds h
      where h.studio_id=p_studio_id and h.client_id=p_client_id and h.released_at is null
        and h.consumed_at is null and h.expires_at>clock_timestamp() for share;
    if not found then return false; end if;
  end if;
  select s.booking_card_policy, c.first_visit_isolated_at is not null into v_policy, v_isolated from public.studios s
    join public.public_booking_holds h on h.studio_id=s.id
    join public.clients c on c.id=h.client_id and c.studio_id=h.studio_id and c.archived_at is null
    where s.id=p_studio_id and h.id=p_hold_id and h.client_id=p_client_id and s.booking_steps_v6_enabled
      and h.consumed_at is null and h.released_at is null and h.expires_at>clock_timestamp() for share of s,h;
  if not found then return false; end if;
  select exists(select from public.first_visit_card_attempts where hold_id=p_hold_id) into v_attempt;
  if v_policy='disabled' or (v_policy='optional' and not v_attempt) then return true; end if;
  if v_isolated and not v_attempt then return false; end if;
  perform 1 from public.consent_form_templates where studio_id=p_studio_id and form_type='card_authorization' for share;
  perform 1 from public.client_payment_methods m
    join public.studio_payment_settings p on p.studio_id=m.studio_id and p.stripe_livemode=m.stripe_livemode
      and p.stripe_account_id=m.stripe_account_id and p.stripe_account_status='enabled' and p.stripe_charges_enabled
    join public.client_stripe_customers c on c.studio_id=m.studio_id and c.client_id=m.client_id
      and c.stripe_account_id=m.stripe_account_id and c.stripe_livemode=m.stripe_livemode
      and c.stripe_customer_id=m.stripe_customer_id
    where m.studio_id=p_studio_id and m.client_id=p_client_id and m.status='active'
      and m.stripe_setup_intent_id is not null
      and m.card_authorization_signature_id=public.current_first_visit_card_signature(p_studio_id,p_client_id)
      and (not v_attempt or exists (
        select from public.first_visit_card_attempts a
        where a.hold_id=p_hold_id and a.studio_id=m.studio_id and a.client_id=m.client_id
          and a.setup_intent_id=m.stripe_setup_intent_id and a.settings_id=p.id and a.account_digest=sha256(convert_to(m.stripe_account_id,'UTF8'))
          and a.stripe_livemode=m.stripe_livemode and a.signature_id=m.card_authorization_signature_id
      ))
      and (m.exp_year,m.exp_month)>=(extract(year from now() at time zone 'UTC'),extract(month from now() at time zone 'UTC'))
    for share of m,p,c;
  return found;
end
$$;
commit;
