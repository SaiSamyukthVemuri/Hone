-- ORDER: apply this BEFORE HONE_BOOKS_STRIPE_FEES is set to "on". With the switch off the application reads
-- nothing from here, so the application may be deployed before or after this file.
-- Migration 0598: real Stripe fees in Hone Books. Stripe's own balance records of a studio's connected
-- account, how far they were read, the date the owner starts using them, and the owner's answer for a
-- processing cost recorded by hand. It reads no Stripe account, changes no payment and no existing row.
-- NOT APPLIED to any hosted database.
-- Rollback: supabase/rollbacks/0598_books_stripe_fees.down.sql

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.practice_finance_settings') is null then
    raise exception 'books_stripe_fees: apply 0570_practice_books_v2.sql first' using errcode = 'check_violation';
  end if;
  if to_regclass('public.practice_stripe_records') is not null then
    raise exception 'books_stripe_fees: already applied' using errcode = 'check_violation';
  end if;
end;
$$;

-- One row per Stripe balance transaction, keyed by Stripe's own id, so a fee can be stored once only.
-- Amounts are Stripe's, in the smallest unit of Stripe's currency. No description and no client data.
create table public.practice_stripe_records (
  studio_id              uuid not null references public.studios (id) on delete cascade,
  stripe_account_id      text not null check (stripe_account_id ~ '^acct_[A-Za-z0-9_]+$'),
  id                     text not null check (id ~ '^txn_[A-Za-z0-9_]+$'),
  livemode               boolean not null,
  type                   text not null check (char_length(type) between 1 and 80),
  category               text check (char_length(category) between 1 and 80),
  source_id              text check (char_length(source_id) between 1 and 255),
  payment_intent_id      text check (char_length(payment_intent_id) between 1 and 255),
  charge_id              text check (char_length(charge_id) between 1 and 255),
  stripe_created_at      timestamptz not null,
  available_on           timestamptz,
  currency               text not null check (currency ~ '^[a-z]{3}$'),
  exchange_rate          numeric check (exchange_rate > 0),
  amount_cents           bigint not null,
  fee_cents              bigint not null,
  net_cents              bigint not null,
  stripe_fee_cents       bigint not null,
  fee_tax_cents          bigint not null,
  application_fee_cents  bigint not null,
  other_fee_cents        bigint not null,
  recorded_at            timestamptz not null default now(),
  primary key (stripe_account_id, id),
  constraint practice_stripe_records_net check (net_cents = amount_cents - fee_cents),
  constraint practice_stripe_records_fee_parts check (fee_cents = stripe_fee_cents + fee_tax_cents + application_fee_cents + other_fee_cents)
);
create index practice_stripe_records_studio_created on public.practice_stripe_records (studio_id, stripe_created_at, id);

-- How far Stripe was read. A payment outside this range is "not read yet", never a zero fee.
create table public.practice_stripe_reads (
  studio_id          uuid not null references public.studios (id) on delete cascade,
  stripe_account_id  text not null check (stripe_account_id ~ '^acct_[A-Za-z0-9_]+$'),
  livemode           boolean not null,
  read_from          timestamptz,
  read_through       timestamptz,
  checked_at         timestamptz,
  failure            text check (failure in ('stripe_unavailable', 'stripe_refused', 'too_many_records')),
  failed_at          timestamptz,
  primary key (studio_id, stripe_account_id, livemode),
  constraint practice_stripe_reads_range check ((read_from is null) = (read_through is null) and read_from <= read_through),
  constraint practice_stripe_reads_failure_pair check ((failure is null) = (failed_at is null))
);

create function public.practice_stripe_records_append_only() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$ begin raise exception 'practice_stripe_records: append-only' using errcode = '23514'; end; $$;
create trigger practice_stripe_records_append_only_trg before update on public.practice_stripe_records
  for each row execute function public.practice_stripe_records_append_only();
revoke all on function public.practice_stripe_records_append_only() from public, anon, authenticated, service_role;

alter table public.practice_stripe_records enable row level security;
alter table public.practice_stripe_reads enable row level security;
create policy practice_stripe_records_owner_select on public.practice_stripe_records for select to authenticated using (public.is_studio_owner(studio_id));
create policy practice_stripe_reads_owner_select on public.practice_stripe_reads for select to authenticated using (public.is_studio_owner(studio_id));
revoke all on public.practice_stripe_records, public.practice_stripe_reads from public, anon, authenticated, service_role;
grant select on public.practice_stripe_records, public.practice_stripe_reads to authenticated, service_role;

-- The only writer. It stores what Stripe returned for an account that belongs to this studio, once per
-- Stripe id, and moves the read range in the same transaction. A record that Stripe now reports with other
-- money is never overwritten: it is counted in out_changed.
create function public.record_practice_stripe_records(
  p_studio_id uuid, p_stripe_account_id text, p_livemode boolean, p_records jsonb,
  p_read_from timestamptz, p_read_through timestamptz, p_failure text default null
)
returns table (out_result text, out_added integer, out_changed integer)
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_added integer := 0;
  v_changed integer := 0;
begin
  if p_studio_id is null or p_stripe_account_id is null or p_livemode is null
     or jsonb_typeof(coalesce(p_records, 'null'::jsonb)) <> 'array' or jsonb_array_length(p_records) > 1000
     or (p_read_from is null) <> (p_read_through is null) or p_read_from > p_read_through then
    return query select 'invalid_input'::text, 0, 0;
    return;
  end if;
  perform 1 from public.studio_payment_settings s
    where s.studio_id = p_studio_id and s.stripe_account_id = p_stripe_account_id and s.stripe_livemode = p_livemode for share;
  if not found then
    return query select 'not_this_studio'::text, 0, 0;
    return;
  end if;
  if not exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id) then
    return query select 'no_country'::text, 0, 0;
    return;
  end if;

  select count(*) into v_changed
    from jsonb_to_recordset(p_records) as n(id text, currency text, amount_cents bigint, fee_cents bigint, stripe_fee_cents bigint, fee_tax_cents bigint, application_fee_cents bigint, other_fee_cents bigint)
    join public.practice_stripe_records r on r.stripe_account_id = p_stripe_account_id and r.id = n.id
   where row(r.studio_id, r.currency, r.amount_cents, r.fee_cents, r.stripe_fee_cents, r.fee_tax_cents, r.application_fee_cents, r.other_fee_cents)
         is distinct from row(p_studio_id, n.currency, n.amount_cents, n.fee_cents, n.stripe_fee_cents, n.fee_tax_cents, n.application_fee_cents, n.other_fee_cents);

  insert into public.practice_stripe_records
    (studio_id, stripe_account_id, livemode, id, type, category, source_id, payment_intent_id, charge_id, stripe_created_at, available_on,
     currency, exchange_rate, amount_cents, fee_cents, net_cents, stripe_fee_cents, fee_tax_cents, application_fee_cents, other_fee_cents)
  select p_studio_id, p_stripe_account_id, p_livemode, n.id, n.type, n.category, n.source_id, n.payment_intent_id, n.charge_id, n.stripe_created_at, n.available_on,
     n.currency, n.exchange_rate, n.amount_cents, n.fee_cents, n.net_cents, n.stripe_fee_cents, n.fee_tax_cents, n.application_fee_cents, n.other_fee_cents
    from jsonb_to_recordset(p_records) as n(id text, type text, category text, source_id text, payment_intent_id text, charge_id text,
      stripe_created_at timestamptz, available_on timestamptz, currency text, exchange_rate numeric, amount_cents bigint, fee_cents bigint, net_cents bigint,
      stripe_fee_cents bigint, fee_tax_cents bigint, application_fee_cents bigint, other_fee_cents bigint)
  on conflict (stripe_account_id, id) do nothing;
  get diagnostics v_added = row_count;

  insert into public.practice_stripe_reads as r (studio_id, stripe_account_id, livemode, read_from, read_through, checked_at, failure, failed_at)
  values (p_studio_id, p_stripe_account_id, p_livemode, p_read_from, p_read_through,
          case when p_failure is null then now() end, p_failure, case when p_failure is not null then now() end)
  on conflict (studio_id, stripe_account_id, livemode) do update set
    read_from = least(r.read_from, excluded.read_from), read_through = greatest(r.read_through, excluded.read_through),
    checked_at = coalesce(excluded.checked_at, r.checked_at), failure = excluded.failure, failed_at = excluded.failed_at;
  return query select 'ok'::text, v_added, v_changed;
end;
$$;
revoke all on function public.record_practice_stripe_records(uuid, text, boolean, jsonb, timestamptz, timestamptz, text) from public, anon, authenticated, service_role;
grant execute on function public.record_practice_stripe_records(uuid, text, boolean, jsonb, timestamptz, timestamptz, text) to service_role;

-- The month from which Books uses Stripe's records instead of costs recorded by hand, as its first day: a cost typed for a month covers all of it, so a start
-- inside a month would lose or repeat some of its fees. Empty: Books as before. stripe_fees_tried_at: when the daily check last took this studio, whatever
-- came of it. It only decides whose turn is next.
alter table public.practice_finance_settings
  add column stripe_fees_from date check (stripe_fees_from >= date '2011-01-01' and extract(day from stripe_fees_from) = 1),
  add column stripe_fees_tried_at timestamptz;

-- The owner's answer for one processing cost recorded by hand on or after that date:
-- same = already in Stripe's records, separate = another cost, empty = not answered (not added, and shown).
alter table public.practice_expenses
  add column stripe_fee_overlap text check (stripe_fee_overlap in ('same', 'separate'));

alter table public.practice_finance_audit drop constraint practice_finance_audit_entity_check;
alter table public.practice_finance_audit add constraint practice_finance_audit_entity_check
  check (entity in ('category', 'budget', 'income', 'import_batch', 'expense', 'receipt', 'stripe_fees'));

create function public.set_practice_stripe_fees_from(p_studio_id uuid, p_from date, p_currency text)
returns void language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  prior date;
begin
  if public.is_studio_owner(p_studio_id) is not true then
    raise exception 'not available' using errcode = '42501';
  end if;
  if p_from > (now() at time zone 'utc')::date + 1 then
    raise exception 'start date is in the future' using errcode = '22023';
  end if;
  if extract(day from p_from) <> 1 then
    raise exception 'start date is not the first of a month' using errcode = '22023';
  end if;
  select p.id into strict actor from public.practitioners p
    where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner';
  select s.stripe_fees_from into prior from public.practice_finance_settings s where s.studio_id = p_studio_id for update;
  if not found then
    insert into public.practice_finance_settings (studio_id, budget_currency, stripe_fees_from) values (p_studio_id, p_currency, p_from);
  elsif prior is distinct from p_from then
    update public.practice_finance_settings set stripe_fees_from = p_from where studio_id = p_studio_id;
  else
    return;
  end if;
  insert into public.practice_finance_audit (studio_id, actor_id, entity, action, detail)
    values (p_studio_id, actor, 'stripe_fees', 'start_date', jsonb_build_object('before', prior, 'after', p_from));
end;
$$;
revoke all on function public.set_practice_stripe_fees_from(uuid, date, text) from public, anon, authenticated, service_role;
grant execute on function public.set_practice_stripe_fees_from(uuid, date, text) to authenticated;

-- Extend both service-only history commands in place, retaining owners and ACLs.
-- Refuse to overwrite any intervening change to the prior body.
do $books_guard$
begin
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = 'public.initialize_studio_payment_jurisdiction_from_history(uuid,text,text,text,text,text,boolean,text[],uuid[])'::regprocedure)
      is distinct from 'f31784feca2f1ef80331fb18d778a24d' then
    raise exception 'Unexpected public.initialize_studio_payment_jurisdiction_from_history definition';
  end if;
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = 'public.initialize_studio_payment_jurisdiction_from_history_v2(uuid,text,text,text,text,text,boolean,text[],uuid[],uuid[],text)'::regprocedure)
      is distinct from '34095a7872a778a915ac720b45658d84' then
    raise exception 'Unexpected public.initialize_studio_payment_jurisdiction_from_history_v2 definition';
  end if;
end;
$books_guard$;

create or replace function public.initialize_studio_payment_jurisdiction_from_history(
  p_studio_id uuid,
  p_payment_country text,
  p_payment_currency text,
  p_actor text,
  p_reason text,
  p_verification_reference text,
  p_acknowledge_configured_prices boolean default false,
  -- F2/F3: the exact test-mode evidence the operator reviewed. NULL = none.
  p_acknowledged_test_account_ids text[] default null,
  p_acknowledged_test_attempt_ids uuid[] default null
)
returns table (
  out_result text,
  out_payment_country text,
  out_payment_currency text
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_country text := upper(btrim(coalesce(p_payment_country, '')));
  v_currency text := lower(btrim(coalesce(p_payment_currency, '')));
  v_actor text := btrim(coalesce(p_actor, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_ack_prices boolean := coalesce(p_acknowledge_configured_prices, false);
  v_reference text := btrim(coalesce(p_verification_reference, ''));
  v_given_accounts text[];
  v_given_attempts uuid[];
  v_need_accounts text[];
  v_need_attempts uuid[];
  v_unlisted text[];
  v_row public.studio_payment_jurisdictions%rowtype;
  -- F5: the pinned universe. Extending it is a reviewed migration.
  c_money_universe constant text[] := array[
    'appointment_payments', 'appointment_settlements', 'client_payment_methods',
    'client_pricing', 'client_stripe_customers', 'manual_fee_charge_attempts',
    'payment_charge_attempts', 'payment_recovery_tokens', 'payment_refund_reviews', 'payment_refunds',
    'pending_booking_payment_sessions', 'services', 'sessions',
    'stripe_account_provisioning_attempts', 'stripe_charge_attempts',
    'stripe_customer_provisioning_attempts', 'stripe_disputes', 'stripe_events',
    'stripe_payment_audit', 'stripe_refund_attempts', 'stripe_refunds',
    'sale_tax_lines', 'studio_payment_settings', 'studios', 'visit_bills',
    'practice_expenses',
    'practice_recurring_expenses',
    'practice_external_income',
    'practice_budgets',
    'practice_finance_settings',
    'practice_stripe_records',
    'practice_stripe_reads',
    'visit_external_payments'
  ];
begin
  if p_studio_id is null
     or not ((v_country = 'CA' and v_currency = 'cad')
             or (v_country = 'US' and v_currency = 'usd'))
     or length(v_actor) not between 1 and 200
     or length(v_reason) not between 1 and 1000
     or array_position(p_acknowledged_test_account_ids, null) is not null
     or array_position(p_acknowledged_test_attempt_ids, null) is not null then
    return query select 'invalid_input'::text, null::text, null::text;
    return;
  end if;

  if length(v_reference) not between 1 and 1000 then
    return query select 'verification_required'::text, null::text, null::text;
    return;
  end if;

  perform 1 from public.studios st where st.id = p_studio_id for no key update;
  if not found then
    return query select 'not_found'::text, null::text, null::text;
    return;
  end if;

  select * into v_row
    from public.studio_payment_jurisdictions j
   where j.studio_id = p_studio_id
   for update;
  if found then
    if v_row.payment_country = v_country and v_row.payment_currency = v_currency then
      return query select 'unchanged'::text, v_row.payment_country, v_row.payment_currency;
    else
      return query select 'refused_already_initialized'::text,
                          v_row.payment_country, v_row.payment_currency;
    end if;
    return;
  end if;

  perform 1 from public.studio_payment_settings s
    where s.studio_id = p_studio_id for share;
  perform 1 from public.studios st where st.id = p_studio_id for update;
  -- F4: a settings row committed between the share lock above and the studio
  -- upgrade is covered from here on.
  perform 1 from public.studio_payment_settings s
    where s.studio_id = p_studio_id for share;

  -- F5: fail closed on any money-shaped table this command does not know.
  select array_agg(c.relname::text order by c.relname)
    into v_unlisted
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p')
     and not (c.relname::text = any (c_money_universe))
     and exists (select 1 from pg_catalog.pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                    and (a.attname in ('currency', 'stripe_account_id')
                         or a.attname::text like '%\_cents' escape '\'));
  if v_unlisted is not null then
    return query select 'refused_unlisted_money_table'::text, null::text, null::text;
    return;
  end if;

  if exists (select 1 from public.appointment_payments ap
              where ap.studio_id = p_studio_id)
     or exists (select 1 from public.pending_booking_payment_sessions ps
                 where ps.studio_id = p_studio_id)
     -- 0446: a tax line needs tax settings, which need a jurisdiction, so a studio still without one cannot have any.
     -- Books data without a jurisdiction cannot establish the studio currency.
     or exists (select 1 from public.practice_expenses b where b.studio_id = p_studio_id)
     or exists (select 1 from public.practice_recurring_expenses b where b.studio_id = p_studio_id)
     -- Books data without a jurisdiction cannot establish the studio currency.
     or exists (select 1 from public.practice_external_income b where b.studio_id = p_studio_id)
     or exists (select 1 from public.practice_budgets b where b.studio_id = p_studio_id)
     or exists (select 1 from public.practice_finance_settings b where b.studio_id = p_studio_id)
     -- Books data without a jurisdiction cannot establish the studio currency.
     or exists (select 1 from public.practice_stripe_records b where b.studio_id = p_studio_id)
     or exists (select 1 from public.practice_stripe_reads b where b.studio_id = p_studio_id)
     or exists (select 1 from public.sale_tax_lines tl
                 where tl.studio_id = p_studio_id) then
    return query select 'refused_unverifiable_history'::text, null::text, null::text;
    return;
  end if;

  -- A null currency is "distinct", so it refuses too.
  if exists (select 1 from public.payment_charge_attempts p
              where p.studio_id = p_studio_id and p.currency is distinct from v_currency)
     or exists (select 1 from public.appointment_settlements t
                 where t.studio_id = p_studio_id and t.currency is distinct from v_currency)
     or exists (select 1 from public.manual_fee_charge_attempts f
                 where f.studio_id = p_studio_id and f.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_charge_attempts sc
                 where sc.studio_id = p_studio_id and sc.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_refunds r
                 where r.studio_id = p_studio_id and r.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_refund_attempts ra
                 where ra.studio_id = p_studio_id and ra.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_disputes d
                 where d.studio_id = p_studio_id and d.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_payment_audit au
                 where au.studio_id = p_studio_id and au.currency is distinct from v_currency)
     -- 0393: the visit payment ledger carries its own currency.
     or exists (select 1 from public.visit_bills vb
                 where vb.studio_id = p_studio_id and vb.currency is distinct from v_currency)
     or exists (select 1 from public.visit_external_payments vp
                 where vp.studio_id = p_studio_id and vp.currency is distinct from v_currency)
     or exists (select 1 from public.payment_refunds pr
                 where pr.studio_id = p_studio_id and pr.currency is distinct from v_currency)
     or exists (select 1 from public.payment_refund_reviews rv
                 where rv.studio_id = p_studio_id and rv.currency is distinct from v_currency) then
    return query select 'refused_currency_history'::text, null::text, null::text;
    return;
  end if;

  -- An observed country is never overridden, in either mode.
  if exists (select 1 from public.studio_payment_settings s
              where s.studio_id = p_studio_id
                and s.stripe_account_id is not null
                and s.stripe_account_country is not null
                and (s.stripe_account_country_conflict is not null
                     or s.stripe_account_country <> v_country)) then
    return query select 'refused_account_mismatch'::text, null::text, null::text;
    return;
  end if;

  -- F6: evidence NO acknowledgement can cure. Live or unknown mode must be
  -- bound and observed; a test-mode row must name a test-mode bound account
  -- (observed as this country, or never observed); only a test-mode
  -- provisioning attempt may name no account at all.
  if exists (select 1 from public.studio_payment_settings s
              where s.studio_id = p_studio_id
                and s.stripe_account_id is not null
                and s.stripe_account_country is null
                and s.stripe_livemode is distinct from false)
     or exists (select 1 from public.studio_named_stripe_accounts(p_studio_id) r
                 where case
                         when r.stripe_livemode is distinct from false then
                           not public.studio_account_acceptable_for_jurisdiction(
                                 p_studio_id, r.stripe_account_id, r.stripe_livemode, v_country, false)
                         when r.stripe_account_id is null then not r.is_attempt
                         else not public.studio_account_acceptable_for_jurisdiction(
                                p_studio_id, r.stripe_account_id, false, v_country, true)
                       end) then
    return query select 'refused_account_unverified'::text, null::text, null::text;
    return;
  end if;

  -- F2/F3: what remains needs acknowledgement, by exact id.
  select coalesce(array_agg(distinct s.stripe_account_id order by s.stripe_account_id), '{}')
    into v_need_accounts
    from public.studio_payment_settings s
   where s.studio_id = p_studio_id and s.stripe_livemode = false
     and s.stripe_account_id is not null and s.stripe_account_country is null;
  select coalesce(array_agg(a.id order by a.id), '{}')
    into v_need_attempts
    from public.stripe_account_provisioning_attempts a
   where a.studio_id = p_studio_id and a.stripe_livemode = false
     and a.stripe_account_id is null;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_accounts
    from unnest(coalesce(p_acknowledged_test_account_ids, '{}')) g;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_attempts
    from unnest(coalesce(p_acknowledged_test_attempt_ids, '{}')) g;

  if v_given_accounts is distinct from v_need_accounts
     or v_given_attempts is distinct from v_need_attempts then
    return query select
      case when cardinality(v_given_accounts) = 0 and cardinality(v_given_attempts) = 0
           then 'refused_test_account_unobserved'
           else 'refused_test_acknowledgement_stale' end,
      null::text, null::text;
    return;
  end if;

  if not v_ack_prices and (
       exists (select 1 from public.services sv
                where sv.studio_id = p_studio_id and coalesce(sv.price_cents, 0) > 0)
    or exists (select 1 from public.client_pricing cp
                where cp.studio_id = p_studio_id)
    or exists (select 1 from public.studios st
                where st.id = p_studio_id
                  and (coalesce(st.late_cancel_fee_cents, 0) > 0
                       or coalesce(st.no_show_fee_cents, 0) > 0))
    or exists (select 1 from public.sessions se
                where se.studio_id = p_studio_id and se.price_paid_cents is not null)
  ) then
    return query select 'refused_priced_configuration'::text, null::text, null::text;
    return;
  end if;

  insert into public.studio_payment_jurisdictions
    (studio_id, payment_country, payment_currency, source, verification_reference)
  values (p_studio_id, v_country, v_currency, 'operator', v_reference);

  insert into public.studio_payment_jurisdiction_changes
    (studio_id, from_country, from_currency, to_country, to_currency,
     actor, reason, prices_acknowledged, verification_reference, history_verified,
     unobserved_test_accounts_acknowledged, unbound_test_attempts_acknowledged)
  values
    (p_studio_id, null, null, v_country, v_currency,
     v_actor, v_reason, v_ack_prices, v_reference, true,
     v_need_accounts, v_need_attempts);

  return query select 'initialized'::text, v_country, v_currency;
end;
$$;

create or replace function public.initialize_studio_payment_jurisdiction_from_history_v2(
  p_studio_id uuid,
  p_payment_country text,
  p_payment_currency text,
  p_actor text,
  p_reason text,
  p_verification_reference text,
  p_acknowledge_configured_prices boolean default false,
  -- F2/F3: the exact test-mode evidence the operator reviewed. NULL = none.
  p_acknowledged_test_account_ids text[] default null,
  p_acknowledged_test_attempt_ids uuid[] default null,
  -- 0257: the failed live/unknown-mode attempts that never bound an account.
  p_acknowledged_failed_attempt_ids uuid[] default null,
  p_failed_attempts_evidence text default null
)
returns table (
  out_result text,
  out_payment_country text,
  out_payment_currency text
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_country text := upper(btrim(coalesce(p_payment_country, '')));
  v_currency text := lower(btrim(coalesce(p_payment_currency, '')));
  v_actor text := btrim(coalesce(p_actor, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_ack_prices boolean := coalesce(p_acknowledge_configured_prices, false);
  v_reference text := btrim(coalesce(p_verification_reference, ''));
  v_given_accounts text[];
  v_given_attempts uuid[];
  v_need_accounts text[];
  v_need_attempts uuid[];
  v_given_failed uuid[];
  v_need_failed uuid[];
  c_failed_evidence constant text := 'stripe_live_account_census_by_studio_metadata';
  v_unlisted text[];
  v_row public.studio_payment_jurisdictions%rowtype;
  -- F5: the pinned universe. Extending it is a reviewed migration.
  c_money_universe constant text[] := array[
    'appointment_payments', 'appointment_settlements', 'client_payment_methods',
    'client_pricing', 'client_stripe_customers', 'manual_fee_charge_attempts',
    'payment_charge_attempts', 'payment_recovery_tokens', 'payment_refund_reviews', 'payment_refunds',
    'pending_booking_payment_sessions', 'services', 'sessions',
    'stripe_account_provisioning_attempts', 'stripe_charge_attempts',
    'stripe_customer_provisioning_attempts', 'stripe_disputes', 'stripe_events',
    'stripe_payment_audit', 'stripe_refund_attempts', 'stripe_refunds',
    'sale_tax_lines', 'studio_payment_settings', 'studios', 'visit_bills',
    'practice_expenses',
    'practice_recurring_expenses',
    'practice_external_income',
    'practice_budgets',
    'practice_finance_settings',
    'practice_stripe_records',
    'practice_stripe_reads',
    'visit_external_payments'
  ];
begin
  if p_studio_id is null
     or not ((v_country = 'CA' and v_currency = 'cad')
             or (v_country = 'US' and v_currency = 'usd'))
     or length(v_actor) not between 1 and 200
     or length(v_reason) not between 1 and 1000
     or array_position(p_acknowledged_test_account_ids, null) is not null
     or array_position(p_acknowledged_test_attempt_ids, null) is not null
     or array_position(p_acknowledged_failed_attempt_ids, null) is not null
     or (coalesce(cardinality(p_acknowledged_failed_attempt_ids), 0) > 0
         and p_failed_attempts_evidence is distinct from c_failed_evidence)
     or (coalesce(cardinality(p_acknowledged_failed_attempt_ids), 0) = 0
         and p_failed_attempts_evidence is not null) then
    return query select 'invalid_input'::text, null::text, null::text;
    return;
  end if;

  if length(v_reference) not between 1 and 1000 then
    return query select 'verification_required'::text, null::text, null::text;
    return;
  end if;

  perform 1 from public.studios st where st.id = p_studio_id for no key update;
  if not found then
    return query select 'not_found'::text, null::text, null::text;
    return;
  end if;

  select * into v_row
    from public.studio_payment_jurisdictions j
   where j.studio_id = p_studio_id
   for update;
  if found then
    if v_row.payment_country = v_country and v_row.payment_currency = v_currency then
      return query select 'unchanged'::text, v_row.payment_country, v_row.payment_currency;
    else
      return query select 'refused_already_initialized'::text,
                          v_row.payment_country, v_row.payment_currency;
    end if;
    return;
  end if;

  perform 1 from public.studio_payment_settings s
    where s.studio_id = p_studio_id for share;
  perform 1 from public.studios st where st.id = p_studio_id for update;
  -- F4: a settings row committed between the share lock above and the studio
  -- upgrade is covered from here on.
  perform 1 from public.studio_payment_settings s
    where s.studio_id = p_studio_id for share;

  -- F5: fail closed on any money-shaped table this command does not know.
  select array_agg(c.relname::text order by c.relname)
    into v_unlisted
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p')
     and not (c.relname::text = any (c_money_universe))
     and exists (select 1 from pg_catalog.pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                    and (a.attname in ('currency', 'stripe_account_id')
                         or a.attname::text like '%\_cents' escape '\'));
  if v_unlisted is not null then
    return query select 'refused_unlisted_money_table'::text, null::text, null::text;
    return;
  end if;

  if exists (select 1 from public.appointment_payments ap
              where ap.studio_id = p_studio_id)
     or exists (select 1 from public.pending_booking_payment_sessions ps
                 where ps.studio_id = p_studio_id)
     -- 0446: a tax line needs tax settings, which need a jurisdiction, so a studio still without one cannot have any.
     -- Books data without a jurisdiction cannot establish the studio currency.
     or exists (select 1 from public.practice_expenses b where b.studio_id = p_studio_id)
     or exists (select 1 from public.practice_recurring_expenses b where b.studio_id = p_studio_id)
     -- Books data without a jurisdiction cannot establish the studio currency.
     or exists (select 1 from public.practice_external_income b where b.studio_id = p_studio_id)
     or exists (select 1 from public.practice_budgets b where b.studio_id = p_studio_id)
     or exists (select 1 from public.practice_finance_settings b where b.studio_id = p_studio_id)
     -- Books data without a jurisdiction cannot establish the studio currency.
     or exists (select 1 from public.practice_stripe_records b where b.studio_id = p_studio_id)
     or exists (select 1 from public.practice_stripe_reads b where b.studio_id = p_studio_id)
     or exists (select 1 from public.sale_tax_lines tl
                 where tl.studio_id = p_studio_id) then
    return query select 'refused_unverifiable_history'::text, null::text, null::text;
    return;
  end if;

  -- A null currency is "distinct", so it refuses too.
  if exists (select 1 from public.payment_charge_attempts p
              where p.studio_id = p_studio_id and p.currency is distinct from v_currency)
     or exists (select 1 from public.appointment_settlements t
                 where t.studio_id = p_studio_id and t.currency is distinct from v_currency)
     or exists (select 1 from public.manual_fee_charge_attempts f
                 where f.studio_id = p_studio_id and f.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_charge_attempts sc
                 where sc.studio_id = p_studio_id and sc.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_refunds r
                 where r.studio_id = p_studio_id and r.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_refund_attempts ra
                 where ra.studio_id = p_studio_id and ra.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_disputes d
                 where d.studio_id = p_studio_id and d.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_payment_audit au
                 where au.studio_id = p_studio_id and au.currency is distinct from v_currency)
     -- 0393: the visit payment ledger carries its own currency.
     or exists (select 1 from public.visit_bills vb
                 where vb.studio_id = p_studio_id and vb.currency is distinct from v_currency)
     or exists (select 1 from public.visit_external_payments vp
                 where vp.studio_id = p_studio_id and vp.currency is distinct from v_currency)
     or exists (select 1 from public.payment_refunds pr
                 where pr.studio_id = p_studio_id and pr.currency is distinct from v_currency)
     or exists (select 1 from public.payment_refund_reviews rv
                 where rv.studio_id = p_studio_id and rv.currency is distinct from v_currency) then
    return query select 'refused_currency_history'::text, null::text, null::text;
    return;
  end if;

  -- An observed country is never overridden, in either mode.
  if exists (select 1 from public.studio_payment_settings s
              where s.studio_id = p_studio_id
                and s.stripe_account_id is not null
                and s.stripe_account_country is not null
                and (s.stripe_account_country_conflict is not null
                     or s.stripe_account_country <> v_country)) then
    return query select 'refused_account_mismatch'::text, null::text, null::text;
    return;
  end if;

  -- F6: evidence NO acknowledgement can cure. Live or unknown mode must be
  -- bound and observed; a test-mode row must name a test-mode bound account
  -- (observed as this country, or never observed); only a test-mode
  -- provisioning attempt may name no account at all.
  -- 0257 (the only behavioural change to F6): a live or unknown-mode attempt that
  -- named no account is not a refusal here when it is failed, terminal and
  -- holds no claim token; whether the operator acknowledged exactly those is
  -- decided just below. A pending or processing one still refuses.
  if exists (select 1 from public.studio_payment_settings s
              where s.studio_id = p_studio_id
                and s.stripe_account_id is not null
                and s.stripe_account_country is null
                and s.stripe_livemode is distinct from false)
     or exists (select 1 from public.studio_named_stripe_accounts(p_studio_id) r
                 left join public.stripe_account_provisioning_attempts fa
                   on r.is_attempt and fa.id = r.attempt_id
                 where case
                         when r.stripe_livemode is distinct from false then
                           case
                             when r.is_attempt and r.stripe_account_id is null
                                  and fa.status = 'failed'
                                  and fa.terminal_at is not null
                                  and fa.processing_claim_token is null then false
                             else not public.studio_account_acceptable_for_jurisdiction(
                                    p_studio_id, r.stripe_account_id, r.stripe_livemode, v_country, false)
                           end
                         when r.stripe_account_id is null then not r.is_attempt
                         else not public.studio_account_acceptable_for_jurisdiction(
                                p_studio_id, r.stripe_account_id, false, v_country, true)
                       end) then
    return query select 'refused_account_unverified'::text, null::text, null::text;
    return;
  end if;

  -- 0257: the failed live/unknown-mode attempts that named no account must be
  -- acknowledged by exact id, together with the fixed evidence value.
  select coalesce(array_agg(a.id order by a.id), '{}')
    into v_need_failed
    from public.stripe_account_provisioning_attempts a
   where a.studio_id = p_studio_id and a.stripe_livemode is distinct from false
     and a.stripe_account_id is null
     and a.status = 'failed' and a.terminal_at is not null
     and a.processing_claim_token is null;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_failed
    from unnest(coalesce(p_acknowledged_failed_attempt_ids, '{}')) g;

  if v_given_failed is distinct from v_need_failed then
    return query select
      case when cardinality(v_given_failed) = 0
           then 'refused_failed_attempt_unacknowledged'
           else 'refused_failed_attempt_acknowledgement_stale' end,
      null::text, null::text;
    return;
  end if;

  -- F2/F3: what remains needs acknowledgement, by exact id.
  select coalesce(array_agg(distinct s.stripe_account_id order by s.stripe_account_id), '{}')
    into v_need_accounts
    from public.studio_payment_settings s
   where s.studio_id = p_studio_id and s.stripe_livemode = false
     and s.stripe_account_id is not null and s.stripe_account_country is null;
  select coalesce(array_agg(a.id order by a.id), '{}')
    into v_need_attempts
    from public.stripe_account_provisioning_attempts a
   where a.studio_id = p_studio_id and a.stripe_livemode = false
     and a.stripe_account_id is null;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_accounts
    from unnest(coalesce(p_acknowledged_test_account_ids, '{}')) g;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_attempts
    from unnest(coalesce(p_acknowledged_test_attempt_ids, '{}')) g;

  if v_given_accounts is distinct from v_need_accounts
     or v_given_attempts is distinct from v_need_attempts then
    return query select
      case when cardinality(v_given_accounts) = 0 and cardinality(v_given_attempts) = 0
           then 'refused_test_account_unobserved'
           else 'refused_test_acknowledgement_stale' end,
      null::text, null::text;
    return;
  end if;

  if not v_ack_prices and (
       exists (select 1 from public.services sv
                where sv.studio_id = p_studio_id and coalesce(sv.price_cents, 0) > 0)
    or exists (select 1 from public.client_pricing cp
                where cp.studio_id = p_studio_id)
    or exists (select 1 from public.studios st
                where st.id = p_studio_id
                  and (coalesce(st.late_cancel_fee_cents, 0) > 0
                       or coalesce(st.no_show_fee_cents, 0) > 0))
    or exists (select 1 from public.sessions se
                where se.studio_id = p_studio_id and se.price_paid_cents is not null)
  ) then
    return query select 'refused_priced_configuration'::text, null::text, null::text;
    return;
  end if;

  insert into public.studio_payment_jurisdictions
    (studio_id, payment_country, payment_currency, source, verification_reference)
  values (p_studio_id, v_country, v_currency, 'operator', v_reference);

  insert into public.studio_payment_jurisdiction_changes
    (studio_id, from_country, from_currency, to_country, to_currency,
     actor, reason, prices_acknowledged, verification_reference, history_verified,
     unobserved_test_accounts_acknowledged, unbound_test_attempts_acknowledged,
     failed_attempts_acknowledged, failed_attempts_evidence)
  values
    (p_studio_id, null, null, v_country, v_currency,
     v_actor, v_reason, v_ack_prices, v_reference, true,
     v_need_accounts, v_need_attempts,
     v_need_failed, case when cardinality(v_need_failed) = 0 then null else c_failed_evidence end);

  return query select 'initialized'::text, v_country, v_currency;
end;
$$;

notify pgrst, 'reload schema';
commit;
