-- ORDER: apply this BEFORE the application change ships
-- Staged, disabled until the separate readiness-gated cutover. Existing first-visit requirements and confirmed appointments stay intact.
begin;
set local lock_timeout = '5s';

alter table public.studios add column booking_all_card_mode text
  constraint studios_booking_all_card_mode_check check (
    booking_all_card_mode is null or
    (booking_card_policy = 'required' and booking_all_card_mode in ('live','test'))
  ) constraint studios_booking_card_rollout check (booking_all_card_mode is null);

-- Installed inert. The separately approved cutover binds exactly one deployment mode.
create function public.booking_card_eligible(s public.studios, target text)
returns boolean language sql stable security definer set search_path = '' as $$
  select target in ('test','live')
    and ($1).booking_steps_v6_enabled is true
    and coalesce(to_jsonb($1)->>'client_portal_enabled','true') = 'true'
    and coalesce(to_jsonb($1)->>'studio_managed_appointments','false') = 'false'
    and exists (
      select from public.studio_payment_settings p
      join public.studio_payment_jurisdictions j on j.studio_id=p.studio_id
        and (j.payment_country,j.payment_currency) in (('CA','cad'),('US','usd'))
        and coalesce(p.stripe_platform,'CA')=j.payment_country
      where p.studio_id=($1).id and p.stripe_livemode=(target='live')
        and p.stripe_account_status='enabled' and p.stripe_charges_enabled
        and p.stripe_payouts_enabled and nullif(btrim(p.stripe_account_id),'') is not null
    ) and (select count(*)=1 and bool_and(nullif(btrim(t.body),'') is not null)
           from public.consent_form_templates t
           where t.studio_id=($1).id and t.is_live and t.status='active'
             and t.form_type='card_authorization');
$$;
revoke all on function public.booking_card_eligible(public.studios,text) from public,anon,authenticated,service_role;

create function public.booking_card_enforce_scope()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='INSERT' then
    if new.booking_all_card_mode is not null then
      raise exception 'Card onboarding incomplete' using errcode='23514';
    end if;
    return new;
  end if;
  if old.booking_all_card_mode is not null then
    if new.booking_all_card_mode is distinct from old.booking_all_card_mode
       or new.booking_card_policy is distinct from 'required' then
      raise exception 'Mandatory booking cards cannot be disabled' using errcode='23514';
    end if;
  elsif public.booking_card_eligible(new::public.studios,tg_argv[0]) then
    new.booking_all_card_mode := tg_argv[0];
    new.booking_card_policy := 'required';
  elsif new.booking_all_card_mode is not null then
    raise exception 'Card onboarding incomplete' using errcode='23514';
  end if;
  return new;
end
$$;
revoke all on function public.booking_card_enforce_scope() from public,anon,authenticated,service_role;

create function public.booking_card_recheck_studio()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  sid uuid;
begin
  if tg_op='DELETE' then sid:=old.studio_id; else sid:=new.studio_id; end if;
  perform 1 from public.studios where id=sid and booking_all_card_mode is null for no key update;
  if found then
    update public.studios s set booking_card_policy='required'
      where s.id=sid and s.booking_all_card_mode is null
        and public.booking_card_eligible(s,tg_argv[0]);
  end if;
  return null;
end
$$;
revoke all on function public.booking_card_recheck_studio() from public,anon,authenticated,service_role;

create function public.all_booking_card_ready(p_studio_id uuid, p_client_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_mode text;
begin
  select booking_all_card_mode into v_mode from public.studios where id=p_studio_id for share;
  if not found then return false; end if;
  if v_mode is null then return true; end if;
  perform 1 from public.clients where studio_id=p_studio_id and id=p_client_id and archived_at is null for share;
  if not found then return false; end if;
  perform 1 from public.consent_form_templates where studio_id=p_studio_id and form_type='card_authorization' for share;
  perform 1 from public.client_payment_methods m
    join public.studio_payment_settings p on p.studio_id=m.studio_id and p.stripe_livemode=m.stripe_livemode
      and p.stripe_account_id=m.stripe_account_id and p.stripe_account_status='enabled' and p.stripe_charges_enabled
    join public.client_stripe_customers c on c.studio_id=m.studio_id and c.client_id=m.client_id
      and c.stripe_account_id=m.stripe_account_id and c.stripe_livemode=m.stripe_livemode
      and c.stripe_customer_id=m.stripe_customer_id
    where m.studio_id=p_studio_id and m.client_id=p_client_id and m.status='active'
      and m.stripe_livemode=(v_mode='live')
      and m.removed_at is null and m.stripe_setup_intent_id ~ '^seti_[a-zA-Z0-9]+$'
      and m.stripe_payment_method_id ~ '^pm_[a-zA-Z0-9]+$'
      and m.card_authorization_signature_id=public.current_first_visit_card_signature(p_studio_id,p_client_id)
      and (m.exp_year,m.exp_month)>=(extract(year from clock_timestamp() at time zone 'UTC'),extract(month from clock_timestamp() at time zone 'UTC'))
    for share of m,p,c;
  return found;
end
$$;
revoke all on function public.all_booking_card_ready(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.all_booking_card_ready(uuid,uuid) to service_role;

-- A desk user can call both authenticated RPCs outside the app. A provider
-- check issues one server-only, slot-bound proof, consumed in the insert.
create schema booking_card_internal;
revoke all on schema booking_card_internal from public,anon,authenticated,service_role;
create unlogged table booking_card_internal.desk_proofs (
  digest bytea primary key,
  receptionist_id uuid not null,
  method_id uuid not null,
  binding bytea not null,
  service_id uuid not null,
  practitioner_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  expires_at timestamptz not null
);
revoke all on booking_card_internal.desk_proofs from public,anon,authenticated,service_role;
alter table booking_card_internal.desk_proofs enable row level security;

create function public.issue_desk_card_proof(
  p_studio_id uuid, p_client_id uuid, p_receptionist_id uuid,
  p_method_id uuid, p_payment_method text, p_customer text, p_account text, p_live boolean,
  p_service_id uuid, p_practitioner_id uuid, p_start timestamptz, p_end timestamptz
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  token uuid := gen_random_uuid();
begin
  if not public.all_booking_card_ready(p_studio_id,p_client_id) or not exists (
    select from public.client_payment_methods m
    join public.studios s on s.id=m.studio_id
    join public.studio_receptionists r on r.studio_id=s.id and r.id=p_receptionist_id and r.active
    where m.id=p_method_id and m.studio_id=p_studio_id and m.client_id=p_client_id
      and m.stripe_payment_method_id=p_payment_method and m.stripe_customer_id=p_customer
      and m.stripe_account_id=p_account and m.stripe_livemode=p_live and m.status='active'
      and s.booking_all_card_mode=case when p_live then 'live' else 'test' end
  ) then raise exception 'booking_card_required' using errcode='HB071'; end if;
  delete from booking_card_internal.desk_proofs where expires_at <= clock_timestamp();
  insert into booking_card_internal.desk_proofs values
    (sha256(convert_to(token::text,'UTF8')),p_receptionist_id,p_method_id,
     sha256(convert_to(jsonb_build_array(p_payment_method,p_account,p_customer,p_live)::text,'UTF8')),
     p_service_id,p_practitioner_id,p_start,p_end,clock_timestamp()+interval '45 seconds');
  return token;
end
$$;
revoke all on function public.issue_desk_card_proof(uuid,uuid,uuid,uuid,text,text,text,boolean,uuid,uuid,timestamptz,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.issue_desk_card_proof(uuid,uuid,uuid,uuid,text,text,text,boolean,uuid,uuid,timestamptz,timestamptz) to service_role;

create function public.require_new_booking_card()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Only the privileged reschedule command moves a visit. It cancels the
  -- same visit in this transaction before linking its single successor.
  if new.rescheduled_from_appointment_id is not null and exists (
    select from public.appointments a where a.id=new.rescheduled_from_appointment_id
      and a.studio_id=new.studio_id and a.client_id=new.client_id
      and a.practitioner_id is not distinct from new.practitioner_id
      and a.service_id is not distinct from new.service_id
      and a.status='cancelled' and a.cancellation_kind='rescheduled'
      and a.rescheduled_to_appointment_id is null and a.cancelled_by='client'
  ) then return new; end if;
  if not public.all_booking_card_ready(new.studio_id,new.client_id) then
    raise exception 'booking_card_required' using errcode='HB071';
  end if;
  if exists (select from public.studios where id=new.studio_id and booking_all_card_mode is not null)
     and (new.created_by_receptionist_id is not null or current_setting('role') in ('authenticated','anon') or auth.role() in ('authenticated','anon')) then
    delete from booking_card_internal.desk_proofs d using public.client_payment_methods m
      where d.digest=sha256(convert_to(nullif(current_setting('request.headers',true),'')::jsonb->>'x-hone-card-proof','UTF8'))
        and d.receptionist_id=new.created_by_receptionist_id
        and d.receptionist_id=public.receptionist_actor_id(new.studio_id)
        and d.binding=sha256(convert_to(jsonb_build_array(m.stripe_payment_method_id,m.stripe_account_id,
          m.stripe_customer_id,m.stripe_livemode)::text,'UTF8'))
        and d.method_id=m.id and m.studio_id=new.studio_id and m.client_id=new.client_id and m.status='active'
        and d.service_id=new.service_id and d.practitioner_id=new.practitioner_id
        and d.starts_at=new.starts_at and d.ends_at=new.ends_at and d.expires_at>clock_timestamp();
    if not found then raise exception 'booking_card_required' using errcode='HB071'; end if;
  end if;
  return new;
end
$$;
revoke all on function public.require_new_booking_card() from public,anon,authenticated,service_role;
create trigger appointments_require_new_booking_card
before insert on public.appointments for each row
when (new.status='confirmed')
execute function public.require_new_booking_card();
commit;
