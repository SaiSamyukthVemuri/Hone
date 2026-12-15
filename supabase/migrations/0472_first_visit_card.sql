-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(prosrc) from pg_proc where oid=to_regprocedure('public.booking_card_requirement_met(uuid,uuid,uuid)')) is distinct from 'c1d7f8fd61cf31b98c823fa05498cf48' then
    raise exception 'unexpected 0471 card guard';
  end if;
end $$;

create table public.first_visit_card_attempts (
  hold_id uuid primary key references public.public_booking_holds(id) on delete cascade,
  studio_id uuid not null,
  client_id uuid not null,
  signature_id uuid not null references public.client_consent_signatures(id),
  settings_id uuid not null references public.studio_payment_settings(id),
  account_digest bytea not null,
  stripe_livemode boolean not null,
  setup_intent_id text unique check (setup_intent_id ~ '^seti_[a-zA-Z0-9]{1,120}$'),
  created_at timestamptz not null default now(),
  foreign key (studio_id,client_id) references public.clients(studio_id,id)
);
alter table public.first_visit_card_attempts enable row level security;
revoke all on public.first_visit_card_attempts from public,anon,authenticated,service_role;
grant select on public.first_visit_card_attempts to service_role;

create function public.current_first_visit_card_signature(p_studio_id uuid,p_client_id uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select s.id from public.client_consent_signatures s
  join public.consent_form_templates t on t.id=s.template_id and t.studio_id=s.studio_id
  where s.studio_id=p_studio_id and s.client_id=p_client_id and s.response='accepted'
    and t.is_live and t.status='active' and t.form_type='card_authorization'
    and t.version=s.template_version
    and s.template_hash=encode(pg_catalog.sha256(convert_to(t.title || E'\n---\n' || t.body || E'\n---\n' || t.version::text,'UTF8')),'hex')
    and (select count(*) from public.consent_form_templates x where x.studio_id=p_studio_id and x.status='active'
      and x.is_live and x.form_type='card_authorization')=1
    and s.id=(select last_sig.id from public.client_consent_signatures last_sig where last_sig.studio_id=p_studio_id
      and last_sig.client_id=p_client_id and last_sig.template_id=t.id order by signed_at desc,id desc limit 1)
$$;

create function public.first_visit_card_scope(p_studio_id uuid,p_client_id uuid,p_hold_id uuid,p_session_id uuid,p_account text,p_live boolean)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select from public.public_booking_holds h
    join public.studios s on s.id=h.studio_id and s.booking_steps_v6_enabled and s.booking_card_policy in ('optional','required')
    join public.clients c on c.studio_id=h.studio_id and c.id=h.client_id and c.archived_at is null and c.awaiting_first_booking
      and c.first_visit_isolated_at is not null and nullif(btrim(coalesce(c.email,c.pending_email)),'') is not null
    join public.client_portal_sessions ps on ps.studio_id=h.studio_id and ps.client_id=h.client_id
      and ps.id=p_session_id and ps.scope='booking' and ps.booking_hold_id=h.id and ps.revoked_at is null and ps.expires_at>clock_timestamp()
    join public.studio_payment_settings p on p.studio_id=h.studio_id and p.stripe_livemode=p_live
      and p.stripe_account_id=p_account and p.stripe_account_status='enabled' and p.stripe_charges_enabled
    where h.studio_id=p_studio_id and h.client_id=p_client_id and h.id=p_hold_id and h.expires_at>clock_timestamp()
      and h.released_at is null and h.consumed_at is null
  )
$$;

create function public.reserve_first_visit_card(p_studio_id uuid,p_client_id uuid,p_hold_id uuid,p_session_id uuid,
  p_account text,p_live boolean,p_signature uuid,p_intent text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_intent text; v_settings uuid;
begin
  perform 1 from public.public_booking_holds where id=p_hold_id and client_id=p_client_id and studio_id=p_studio_id for update;
  if not found or p_signature is null or p_signature is distinct from public.current_first_visit_card_signature(p_studio_id,p_client_id)
      or not public.first_visit_card_scope(p_studio_id,p_client_id,p_hold_id,p_session_id,p_account,p_live)
    then return null; end if;
  select id into v_settings from public.studio_payment_settings
    where studio_id=p_studio_id and stripe_account_id=p_account and stripe_livemode=p_live
      and stripe_charges_enabled and stripe_account_status='enabled' for share;
  if not found then return null; end if;
  insert into public.first_visit_card_attempts as a (hold_id,studio_id,client_id,signature_id,settings_id,account_digest,stripe_livemode,setup_intent_id)
    values(p_hold_id,p_studio_id,p_client_id,p_signature,v_settings,sha256(convert_to(p_account,'UTF8')),p_live,p_intent)
    on conflict (hold_id) do update set setup_intent_id=coalesce(a.setup_intent_id,excluded.setup_intent_id)
    where a.studio_id=p_studio_id and a.client_id=p_client_id and a.signature_id=p_signature and a.settings_id=v_settings and a.account_digest=excluded.account_digest
      and a.stripe_livemode=p_live and (a.setup_intent_id is null or p_intent is null or a.setup_intent_id=p_intent)
    returning setup_intent_id into v_intent;
  if not found then return null; end if;
  return jsonb_build_object('intent',v_intent);
end
$$;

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
  if not v_attempt and v_policy in ('disabled','optional') then return true; end if;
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
-- Constraint: 0032 remains the only claim algorithm. Ordinary callers retain its normalized-email check.
do $$
begin
  if (select md5(prosrc) from pg_proc where oid=to_regprocedure('public.create_or_claim_stripe_customer_provisioning(uuid,uuid,text,boolean)')) is distinct from 'f7d2b909fb9fafd6d4b28869aadbcfa5' then
    raise exception 'unexpected provisioning predecessor';
  end if;
end $$;
create function public.claim_first_visit_stripe_customer(
  p_session_id uuid,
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
  if p_session_id is null then
  if not exists (
    select 1 from public.clients c
    where c.id = p_client_id
      and c.studio_id = p_studio_id
      and c.normalized_email is not null
  ) then
    raise exception 'client % does not belong to studio % or has no normalized_email (required for Stripe Customer provisioning)', p_client_id, p_studio_id
      using errcode = 'P0002';
  end if;

  elsif not exists (
    select from public.first_visit_card_attempts a
    where a.client_id=p_client_id and a.studio_id=p_studio_id and a.account_digest=sha256(convert_to(p_stripe_account_id,'UTF8'))
      and exists (select from public.studio_payment_settings settings where settings.id=a.settings_id
        and settings.studio_id=p_studio_id and settings.stripe_livemode=p_stripe_livemode and settings.stripe_account_id=p_stripe_account_id)
      and a.stripe_livemode=p_stripe_livemode and a.signature_id=public.current_first_visit_card_signature(p_studio_id,p_client_id)
      and public.first_visit_card_scope(p_studio_id,p_client_id,a.hold_id,p_session_id,p_stripe_account_id,p_stripe_livemode)
  ) then raise exception 'invalid booking session' using errcode='42501';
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
language sql security definer set search_path = '' as $$
  select * from public.claim_first_visit_stripe_customer(null,p_client_id,p_studio_id,p_stripe_account_id,p_stripe_livemode)
$$;
revoke all on function public.first_visit_card_scope(uuid,uuid,uuid,uuid,text,boolean),
  public.current_first_visit_card_signature(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.claim_first_visit_stripe_customer(uuid,uuid,uuid,text,boolean),
  public.booking_card_requirement_met(uuid,uuid,uuid),public.reserve_first_visit_card(uuid,uuid,uuid,uuid,text,boolean,uuid,text)
  from public,anon,authenticated;
grant execute on function public.claim_first_visit_stripe_customer(uuid,uuid,uuid,text,boolean),
  public.booking_card_requirement_met(uuid,uuid,uuid),public.reserve_first_visit_card(uuid,uuid,uuid,uuid,text,boolean,uuid,text)
  to service_role;
commit;
