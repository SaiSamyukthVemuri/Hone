-- 0732: restore the four exact earlier contracts only before any decision.
-- Revert the dependent app first. Once any operator decision exists, keep this
-- audit history and use a separately reviewed forward correction instead.
begin;
set local lock_timeout = '5s';
lock table public.us_texting_decisions, public.us_texting_number_orders in access exclusive mode;
do $$
begin
  if exists (select 1 from public.us_texting_number_orders) then
    raise exception '0732: purchase receipts must be preserved' using errcode='23514';
  end if;
  if exists (select 1 from public.us_texting_decisions) then
    raise exception '0732: enrollment decisions must be preserved' using errcode = '23514';
  end if;
end;
$$;

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.claim_confirmed_studio_sms_sender(uuid,uuid,text,text,text,uuid,timestamptz,text,text,text,boolean,boolean,text,text,text)')) is distinct from '29a3a8e84a0ff50e6a9de7b53534a61e' then
    raise exception '0732: unexpected claim_confirmed_studio_sms_sender definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.activate_verified_studio_sms_sender(uuid,uuid,text)')) is distinct from '467754fcdabf63e3aea6e9fc23815726' then
    raise exception '0732: unexpected activate_verified_studio_sms_sender definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_own_number_plan(uuid)')) is distinct from '33afc7ceb7c0ca76fd3943732b0049f0' then
    raise exception '0732: unexpected studio_own_number_plan definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.record_us_number_purchase_refusal(uuid,text,integer,integer,integer)')) is distinct from '8e0068831344bbedb02fbdd7e547ccae' then
    raise exception '0732: unexpected record_us_number_purchase_refusal definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.guard_us_number_purchase_binding()')) is distinct from '6336d1ffb78ad8b47edeea28aa80b8db' then
    raise exception '0732: unexpected guard_us_number_purchase_binding definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.allow_studio_number_purchase(uuid,text,integer,boolean)')) is distinct from '137839ef21942a8c8b0aaeb54a2c4fb2' then
    raise exception '0732: unexpected allow_studio_number_purchase definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.reserve_studio_texts(text,integer)')) is distinct from '888dea9f46c886aad68b70b8c2deca42' then
    raise exception '0732: unexpected reserve_studio_texts definition' using errcode = '23514';
  end if;
end;
$$;

create or replace function public.activate_verified_studio_sms_sender(
  p_studio_id          uuid,
  p_expected_sender_id uuid,
  p_expected_phone     text
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row public.studio_sms_senders%rowtype;
begin
  if p_studio_id is null or p_expected_sender_id is null
     or p_expected_phone is null
     or p_expected_phone !~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$' then
    return 'invalid_input';
  end if;

  select *
    into v_row
    from public.studio_sms_senders s
   where s.studio_id = p_studio_id
     and s.status <> 'released'
   for update;

  if v_row.id is null or v_row.id <> p_expected_sender_id
     or v_row.phone_number is distinct from p_expected_phone then
    return 'sender_changed';
  end if;

  if v_row.status = 'active' then
    return 'already_active';
  end if;
  if v_row.status <> 'awaiting_verification' then
    return 'sender_changed';
  end if;

  if not exists (
    select 1
      from public.studio_sms_sender_registrations r
     where r.studio_id    = p_studio_id
       and r.sender_id    = v_row.id
       and r.phone_number = v_row.phone_number
       and r.kind         = 'toll_free_verification'
       and r.status       = 'approved'
  ) then
    return 'not_approved';
  end if;

  update public.studio_sms_senders
     set status              = 'active',
         carrier_verified_at = now(),
         last_error_code     = null,
         last_error_at       = null
   where id = v_row.id;

  return 'activated';
end;
$$;

create or replace function public.reserve_studio_texts(p_account_sid text, p_parts integer)
returns table (studio_id uuid, decision text, reached text[])
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_state record;
begin
  -- One studio's texts wait for each other here, so its last parts are never given out twice.
  perform 1 from public.studio_twilio_accounts a where a.account_sid = p_account_sid for no key update;
  select s.* into strict v_state from public.texting_limit_state(p_account_sid, p_parts) s;
  if v_state.decision = 'open' then
    insert into public.studio_texting_days as d (account_sid, day, parts)
    values (p_account_sid, (now() at time zone 'UTC')::date, p_parts)
    on conflict (account_sid, day) do update set parts = d.parts + excluded.parts;
  end if;
  return query select v_state.studio_id, v_state.decision, v_state.reached;
end;
$$;

create or replace function public.allow_studio_number_purchase(p_studio_id uuid, p_claim_key text, p_lease_generation integer, p_needs_no_plan boolean)
returns table (answer text, bought_today integer, held_now integer)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_set     public.texting_limit_settings%rowtype;
  v_account text;
  v_today   integer;
  v_held    integer;
begin
  select s.* into strict v_set from public.texting_limit_settings s for update;

  select s.account_sid into v_account
    from public.studio_sms_senders s
   where s.studio_id = p_studio_id and s.provisioning_claim_key = p_claim_key and s.provisioning_lease_generation = p_lease_generation
     and s.status = 'provisioning' and s.phone_number_sid is null and s.account_owner = 'hone';
  if not found then
    return query select 'lease_lost'::text, null::integer, null::integer;
    return;
  end if;

  if p_needs_no_plan is distinct from true and not exists (
    select 1 from public.hone_admin_subscriptions(p_studio_id) x
     where x.status in ('active', 'canceling') and (x.cancel_at is null or x.cancel_at > clock_timestamp())
  ) then
    return query select 'no_plan'::text, null::integer, null::integer;
    return;
  end if;

  select count(*) filter (where b.allowed_at > clock_timestamp() - interval '24 hours'),
         count(*) filter (where s.status is distinct from 'released')
    into v_today, v_held
    from public.studio_number_purchases b
    left join public.studio_sms_senders s on s.provisioning_claim_key = b.claim_key
   where not (coalesce(s.status, '') = 'released' and s.phone_number_sid is null);

  if exists (select 1 from public.studio_number_purchases b where b.claim_key = p_claim_key) then
    return query select 'allowed'::text, v_today, v_held;
    return;
  end if;
  if v_held >= v_set.numbers_held then
    return query select 'held_limit'::text, v_today, v_held;
    return;
  end if;
  if v_today >= v_set.numbers_per_day then
    return query select 'day_limit'::text, v_today, v_held;
    return;
  end if;
  insert into public.studio_number_purchases (claim_key, studio_id, account_sid) values (p_claim_key, p_studio_id, v_account);
  return query select 'allowed'::text, v_today + 1, v_held + 1;
end;
$$;

create or replace function public.studio_own_number_plan(p_studio_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if not exists (select 1 from public.studio_sms_senders s
                  where s.studio_id = p_studio_id and s.status <> 'released' and s.phone_number_sid is not null
                    and s.account_owner = 'hone') then
    return 'no_number';
  end if;
  if public.studio_has_running_plan(p_studio_id) then
    return 'runs';
  end if;
  return 'no_plan';
end;
$$;

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.activate_verified_studio_sms_sender(uuid,uuid,text)')) is distinct from 'db23923b8074cec3f82e6006a6a907d9' then
    raise exception '0732: unexpected activate_verified_studio_sms_sender definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.studio_own_number_plan(uuid)')) is distinct from 'd7306698de87b21856c275972ae8f3d0' then
    raise exception '0732: unexpected studio_own_number_plan definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.allow_studio_number_purchase(uuid,text,integer,boolean)')) is distinct from '966c2ffade708bed8b59aff6d550117f' then
    raise exception '0732: unexpected allow_studio_number_purchase definition' using errcode = '23514';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.reserve_studio_texts(text,integer)')) is distinct from '08e45df59d3c0de32c3ae4b1ead10af9' then
    raise exception '0732: unexpected reserve_studio_texts definition' using errcode = '23514';
  end if;
end;
$$;


drop trigger guard_us_number_purchase_binding on public.studio_sms_senders;
drop function public.guard_us_number_purchase_binding();
drop function public.record_us_number_purchase_refusal(uuid,text,integer,integer,integer);
drop table public.us_texting_number_orders;
drop function public.record_us_texting_decision(bigint,text,uuid,uuid,text,uuid,uuid,timestamptz);
drop function public.claim_confirmed_studio_sms_sender(uuid,uuid,text,text,text,uuid,timestamptz,text,text,text,boolean,boolean,text,text,text);
drop function public.us_texting_entitlement(uuid,text,uuid);
drop function public.us_texting_verified_owner(uuid,uuid);
drop table public.us_texting_decisions;
drop function public.us_texting_decisions_immutable();

commit;
