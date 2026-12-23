-- ORDER: apply this BEFORE the application change ships
-- Migration: practice expenses (Hone Financials, Freshbos integration).
-- Synthetic qualification only. Hosted application requires separate approval.
--
-- Shape follows Freshbos's expenses / recurring_expenses / recurring_expense_runs / files tables
-- (src/db/schema.ts at 80e65030), changed for Hone: every row carries studio_id, money is bigint
-- minor units (Freshbos keeps decimal text), tax is one recorded amount plus a recoverable flag,
-- business-use percent is added, rows are voided instead of deleted, and every change is audited.

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.studios') is null or to_regclass('public.practitioners') is null
     or to_regprocedure('public.is_studio_owner(uuid)') is null then
    raise exception 'practice_expenses: studios, practitioners or is_studio_owner is missing' using errcode = 'check_violation';
  end if;
  if to_regclass('public.practice_expenses') is not null then
    raise exception 'practice_expenses: already exists' using errcode = 'check_violation';
  end if;
end;
$$;

create table public.practice_expense_receipts (
  id            uuid primary key default gen_random_uuid(),
  studio_id     uuid not null references public.studios (id) on delete cascade,
  storage_path  text not null check (storage_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{2,5}$'),
  media_type    text not null check (media_type in ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf')),
  byte_size     integer not null check (byte_size between 1 and 10485760),
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  original_name text check (original_name is null or char_length(original_name) <= 200),
  uploaded_by   uuid not null,
  uploaded_at   timestamptz not null default now(),
  constraint practice_expense_receipts_id_studio_key unique (id, studio_id),
  constraint practice_expense_receipts_path_studio check (
    storage_path = studio_id::text || '/' || id::text || '.' ||
      case media_type when 'image/jpeg' then 'jpg' when 'application/pdf' then 'pdf' else split_part(media_type, '/', 2) end
  ),
  constraint practice_expense_receipts_uploader_fk foreign key (uploaded_by, studio_id) references public.practitioners (id, studio_id) on delete restrict
);
create index practice_expense_receipts_sha on public.practice_expense_receipts (studio_id, sha256);

create table public.practice_recurring_expenses (
  id                    uuid primary key default gen_random_uuid(),
  studio_id             uuid not null references public.studios (id) on delete cascade,
  frequency             text not null check (frequency ~ '^[0-9]{0,3}[dwmy]$'),
  next_date             date,
  anchor_day            smallint check (anchor_day between 1 and 31),
  end_date              date,
  occurrences           integer not null default 0 check (occurrences >= 0),
  paused                boolean not null default false,
  vendor                text check (vendor is null or char_length(vendor) <= 200),
  category_key          text not null check (char_length(category_key) between 1 and 60),
  total_cents           bigint not null check (total_cents > 0 and total_cents <= 99999999999),
  tax_cents             bigint not null default 0 check (tax_cents >= 0),
  tax_recoverable       boolean not null default false,
  business_use_percent  smallint not null default 100 check (business_use_percent between 1 and 100),
  currency              text not null check (currency ~ '^[A-Z]{3}$'),
  payment_method        text not null check (payment_method in ('card', 'debit', 'cash', 'e_transfer', 'bank', 'other')),
  notes                 text check (notes is null or char_length(notes) <= 2000),
  created_by            uuid not null,
  created_at            timestamptz not null default now(),
  constraint practice_recurring_expenses_id_studio_key unique (id, studio_id),
  constraint practice_recurring_expenses_tax_lt_total check (tax_cents < total_cents),
  constraint practice_recurring_expenses_creator_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id) on delete restrict
);

create table public.practice_expenses (
  id                     uuid primary key default gen_random_uuid(),
  studio_id              uuid not null references public.studios (id) on delete cascade,
  client_request_id      uuid not null,
  incurred_on            date not null,
  vendor                 text check (vendor is null or char_length(vendor) <= 200),
  category_key           text not null check (char_length(category_key) between 1 and 60),
  total_cents            bigint not null check (total_cents <> 0 and abs(total_cents) <= 99999999999),
  tax_cents              bigint not null default 0,
  tax_recoverable        boolean not null default false,
  business_use_percent   smallint not null default 100 check (business_use_percent between 1 and 100),
  currency               text not null check (currency ~ '^[A-Z]{3}$'),
  payment_method         text not null check (payment_method in ('card', 'debit', 'cash', 'e_transfer', 'bank', 'other')),
  notes                  text check (notes is null or char_length(notes) <= 2000),
  receipt_id             uuid,
  recurring_template_id  uuid,
  recurring_date         date,
  voided_at              timestamptz,
  voided_by              uuid,
  created_by             uuid not null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  -- Constraint: a refund is negative; its tax is negative too and smaller than the refund.
  constraint practice_expenses_tax_lt_total check (abs(tax_cents) < abs(total_cents) and (tax_cents = 0 or sign(tax_cents) = sign(total_cents))),
  constraint practice_expenses_recoverable_needs_tax check (not tax_recoverable or tax_cents <> 0),
  constraint practice_expenses_void_pair check ((voided_at is null) = (voided_by is null)),
  constraint practice_expenses_recurring_pair check ((recurring_template_id is null) = (recurring_date is null)),
  -- Idempotency: a retried save is the same row.
  constraint practice_expenses_request_key unique (studio_id, client_request_id),
  -- Freshbos's run claim, as a constraint: one expense per template per date.
  constraint practice_expenses_recurring_once unique (studio_id, recurring_template_id, recurring_date),
  constraint practice_expenses_receipt_fk foreign key (receipt_id, studio_id) references public.practice_expense_receipts (id, studio_id) on delete restrict,
  constraint practice_expenses_template_fk foreign key (recurring_template_id, studio_id) references public.practice_recurring_expenses (id, studio_id) on delete restrict,
  constraint practice_expenses_creator_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id) on delete restrict,
  constraint practice_expenses_voider_fk foreign key (voided_by, studio_id) references public.practitioners (id, studio_id) on delete restrict
);
create index practice_expenses_studio_date on public.practice_expenses (studio_id, incurred_on);

-- Append-only audit of every expense change (who, when, before and after).
create table public.practice_expense_events (
  id           bigint generated always as identity primary key,
  studio_id    uuid not null references public.studios (id) on delete cascade,
  expense_id   uuid not null,
  action       text not null check (action in ('created', 'updated', 'voided')),
  actor_user   uuid,
  before_row   jsonb,
  after_row    jsonb not null,
  at           timestamptz not null default now()
);
create index practice_expense_events_expense on public.practice_expense_events (studio_id, expense_id, at);

create function public.practice_expenses_guard() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'practice_expenses: expenses are voided, not deleted' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    if old.voided_at is not null then
      raise exception 'practice_expenses: a voided expense cannot change' using errcode = '23514';
    end if;
    if new.studio_id <> old.studio_id or new.id <> old.id or new.client_request_id <> old.client_request_id
       or new.created_by <> old.created_by or new.created_at <> old.created_at
       or new.recurring_template_id is distinct from old.recurring_template_id
       or new.recurring_date is distinct from old.recurring_date then
      raise exception 'practice_expenses: identity columns are fixed' using errcode = '23514';
    end if;
    new.updated_at := now();
  end if;
  insert into public.practice_expense_events (studio_id, expense_id, action, actor_user, before_row, after_row)
  values (new.studio_id, new.id,
          case when tg_op = 'INSERT' then 'created' when new.voided_at is not null and old.voided_at is null then 'voided' else 'updated' end,
          auth.uid(),
          case when tg_op = 'UPDATE' then to_jsonb(old) else null end,
          to_jsonb(new));
  return new;
end;
$$;
create trigger practice_expenses_guard_trg before insert or update or delete on public.practice_expenses
  for each row execute function public.practice_expenses_guard();

create function public.practice_expense_events_append_only() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$ begin raise exception 'practice_expense_events: append-only' using errcode = '23514'; end; $$;
create trigger practice_expense_events_append_only_trg before update or delete on public.practice_expense_events
  for each row execute function public.practice_expense_events_append_only();

-- Owner-only. Staff, other studios and anonymous users see nothing.
alter table public.practice_expenses enable row level security;
alter table public.practice_expense_receipts enable row level security;
alter table public.practice_recurring_expenses enable row level security;
alter table public.practice_expense_events enable row level security;

create policy practice_expenses_owner_select on public.practice_expenses for select to authenticated using (public.is_studio_owner(studio_id));
create policy practice_expenses_owner_insert on public.practice_expenses for insert to authenticated with check (public.is_studio_owner(studio_id));
create policy practice_expenses_owner_update on public.practice_expenses for update to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));

create policy practice_expense_receipts_owner_select on public.practice_expense_receipts for select to authenticated using (public.is_studio_owner(studio_id));
create policy practice_expense_receipts_owner_insert on public.practice_expense_receipts for insert to authenticated with check (public.is_studio_owner(studio_id));

create policy practice_recurring_owner_select on public.practice_recurring_expenses for select to authenticated using (public.is_studio_owner(studio_id));
create policy practice_recurring_owner_insert on public.practice_recurring_expenses for insert to authenticated with check (public.is_studio_owner(studio_id));
create policy practice_recurring_owner_update on public.practice_recurring_expenses for update to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));

create policy practice_expense_events_owner_select on public.practice_expense_events for select to authenticated using (public.is_studio_owner(studio_id));

revoke all on public.practice_expenses, public.practice_expense_receipts, public.practice_recurring_expenses, public.practice_expense_events from anon;
grant select, insert, update on public.practice_expenses, public.practice_recurring_expenses to authenticated;
grant select, insert on public.practice_expense_receipts to authenticated;
grant select on public.practice_expense_events to authenticated;
revoke execute on function public.practice_expenses_guard(), public.practice_expense_events_append_only() from public, anon, authenticated;

-- Private bucket for receipt originals, keyed <studio_id>/<receipt_id>.<ext>.
-- (Storage section is skipped where the storage schema is absent, e.g. the local isolation harness.)
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('practice-receipts', 'practice-receipts', false, 10485760,
            array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','application/pdf'])
    on conflict (id) do nothing;
    if not exists (
      select 1 from storage.buckets where id = 'practice-receipts' and name = 'practice-receipts'
        and public is false and file_size_limit = 10485760
        and allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','application/pdf']
    ) then
      raise exception 'practice-receipts bucket configuration mismatch' using errcode = '23514';
    end if;
    execute $p$create policy practice_receipts_owner_read on storage.objects for select to authenticated
      using (bucket_id = 'practice-receipts' and public.is_studio_owner(case when (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then ((storage.foldername(name))[1])::uuid end))$p$;
    execute $p$create policy practice_receipts_owner_write on storage.objects for insert to authenticated
      with check (bucket_id = 'practice-receipts'
        and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|png|gif|webp|heic|heif|pdf)$'
        and public.is_studio_owner(case when (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then ((storage.foldername(name))[1])::uuid end))$p$;
  end if;
end;
$$;


-- Extend both service-only history commands in place, retaining owners and ACLs.
-- Refuse to overwrite any intervening change to the prior body.
do $books_guard$
begin
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = 'public.initialize_studio_payment_jurisdiction_from_history(uuid,text,text,text,text,text,boolean,text[],uuid[])'::regprocedure)
      is distinct from 'a4ca245967fd3a4e28e42978fd88e239' then
    raise exception 'Unexpected public.initialize_studio_payment_jurisdiction_from_history definition';
  end if;
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = 'public.initialize_studio_payment_jurisdiction_from_history_v2(uuid,text,text,text,text,text,boolean,text[],uuid[],uuid[],text)'::regprocedure)
      is distinct from '5cb18be00e12386704617809c903e6d4' then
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

commit;
