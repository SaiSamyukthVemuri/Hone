-- ===========================================================================
-- 0620: COMMISSION TRACKING, step 1 of 2: tables, rules, access
-- ===========================================================================
-- What a studio owes each practitioner on treatment money it has collected.
--
-- NO SECOND PAYMENT LEDGER. The money stays in payment_charge_attempts, appointment_settlements, visit_external_payments
-- and payment_refunds. Commission is worked out from those rows by the app each time it is read. A row is copied here
-- only when the owner finalizes a statement, so a closed period can always be shown exactly as it was.
-- No existing table or trigger changes, except that platform_rollouts accepts one more key. The two functions that set a
-- studio's payment currency learn the new table names and are otherwise as they were.
--
--   commission_settings            one row per studio; tracking is off until the owner switches it on
--   commission_agreements          append-only versions; practitioner_id null is the studio default
--   visit_contribution_sets        who worked on a visit when the owner states it; append-only, newest wins
--   visit_contributions            the people in one set
--   commission_adjustments         bonuses and corrections entered by the owner, with a reason; append-only
--   commission_statements          one finalized statement; never edited except the carried-forward link
--   commission_statement_lines     the frozen lines of one statement
--   commission_payments            the owner's record that a statement was paid outside Hone; undone by voiding
--   commission_events              append-only history of who changed what
--
-- WRITES. No role holds a write grant. 0621's commands are the only writers, and every one checks the owner.
-- READS. Owners read their studio's rows. A practitioner reads their own agreements, adjustments, statements and
-- payments, and only while the owner has switched personal earnings on. Front desk has no access.
-- Foreign keys use NO ACTION so that erasing a studio cascades to all of them in one statement.
-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.commission_settings') is not null then
    raise exception '0620: commission tables already exist' using errcode = 'check_violation';
  end if;
  if to_regclass('public.payment_refunds') is null or to_regclass('public.visit_external_payments') is null
     or to_regclass('public.appointment_settlements') is null or to_regprocedure('public.platform_rollout_enabled_for(text,uuid)') is null then
    raise exception '0620: a table or function this migration builds on is missing' using errcode = 'check_violation';
  end if;
end;
$$;

-- One more rollout key. The list is read from the live constraint, so a key added by another release is kept.
do $$
declare v_def text; v_keys text[];
begin
  select pg_get_constraintdef(c.oid) into v_def from pg_constraint c
   where c.conrelid = 'public.platform_rollouts'::regclass and c.conname = 'platform_rollouts_key_check';
  if v_def is null then raise exception '0620: platform_rollouts_key_check is missing' using errcode = 'check_violation'; end if;
  select array_agg(m[1]) into v_keys from regexp_matches(v_def, '''([a-z0-9_]+)''', 'g') m;
  if 'commissions' = any (v_keys) then raise exception '0620: the commissions rollout already exists' using errcode = 'check_violation'; end if;
  if v_keys is null or exists (select 1 from public.platform_rollouts r where r.key <> all (v_keys)) then
    raise exception '0620: could not read the rollout keys' using errcode = 'check_violation';
  end if;
  alter table public.platform_rollouts drop constraint platform_rollouts_key_check;
  execute format('alter table public.platform_rollouts add constraint platform_rollouts_key_check check (key in (%s))',
    (select string_agg(quote_literal(k), ', ') from unnest(v_keys || 'commissions'::text) k));
end;
$$;
insert into public.platform_rollouts (key, mode) values ('commissions', 'off');

-- The shape of an agreement's rules. The app shows friendly messages; this is the wall.
--   [{ "id": "r1", "for": {"all": true} | {"services": [uuid]} | {"modalities": [text]},
--      "pay": {"type":"percent","bps":4000} | {"type":"tiers","tiers":[{"from_cents":0,"bps":3500},...]}
--           | {"type":"fixed","cents":2500,"earned":"completed"|"paid"} | {"type":"none"} }]
-- Exactly one rule covers everything. A service rule beats a treatment-type rule, which beats that one. The same
-- service or treatment type may appear once, so two rules can never both apply.
create function public.commission_rules_valid(p_rules jsonb) returns boolean
language plpgsql immutable set search_path = pg_catalog, pg_temp
as $$
declare r jsonb; t jsonb; k text; v_all integer := 0; v_seen text[] := '{}'; v_ids text[] := '{}'; v_prev bigint; n integer;
begin
  if jsonb_typeof(p_rules) is distinct from 'array' or jsonb_array_length(p_rules) not between 1 and 50 then return false; end if;
  for r in select * from jsonb_array_elements(p_rules) loop
    if jsonb_typeof(r) <> 'object' or jsonb_typeof(r->'id') is distinct from 'string' or char_length(r->>'id') not between 1 and 40
       or (r->>'id') = any (v_ids) then return false; end if;
    v_ids := v_ids || (r->>'id');
    if jsonb_typeof(r->'for') is distinct from 'object' or (select count(*) from jsonb_object_keys(r->'for')) <> 1 then return false; end if;
    if r->'for' ? 'all' then
      if r->'for'->'all' <> 'true'::jsonb then return false; end if;
      v_all := v_all + 1;
    elsif r->'for' ? 'services' or r->'for' ? 'modalities' then
      k := case when r->'for' ? 'services' then 'services' else 'modalities' end;
      if jsonb_typeof(r->'for'->k) <> 'array' or jsonb_array_length(r->'for'->k) = 0 then return false; end if;
      for t in select * from jsonb_array_elements(r->'for'->k) loop
        if jsonb_typeof(t) <> 'string' then return false; end if;
        if k = 'services' and (t #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
        if k = 'modalities' and (t #>> '{}') not in ('electrolysis', 'laser', 'consultation') then return false; end if;
        if (k || (t #>> '{}')) = any (v_seen) then return false; end if;
        v_seen := v_seen || (k || (t #>> '{}'));
      end loop;
    else return false; end if;
    case r->'pay'->>'type'
      when 'none' then null;
      -- Back to the studio's own rate: only for a person, and only on its own.
      when 'studio' then if jsonb_array_length(p_rules) <> 1 or not (r->'for' ? 'all') then return false; end if;
      when 'percent' then
        if not public.commission_whole_between(r->'pay'->'bps', 0, 10000) then return false; end if;
      when 'fixed' then
        if not public.commission_whole_between(r->'pay'->'cents', 0, 200000) or coalesce(r->'pay'->>'earned', '') not in ('completed', 'paid') then return false; end if;
      when 'tiers' then
        if jsonb_typeof(r->'pay'->'tiers') is distinct from 'array' or jsonb_array_length(r->'pay'->'tiers') not between 1 and 10 then return false; end if;
        v_prev := null; n := 0;
        for t in select * from jsonb_array_elements(r->'pay'->'tiers') loop
          if not public.commission_whole_between(t->'bps', 0, 10000) or not public.commission_whole_between(t->'from_cents', 0, 100000000) then return false; end if;
          if (n = 0 and (t->>'from_cents')::bigint <> 0) or (n > 0 and (t->>'from_cents')::bigint <= v_prev) then return false; end if;
          v_prev := (t->>'from_cents')::bigint; n := n + 1;
        end loop;
      else return false;
    end case;
  end loop;
  return v_all = 1;
end;
$$;
create function public.commission_whole_between(p jsonb, p_min bigint, p_max bigint) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp
as $$ select case when jsonb_typeof(p) = 'number' and (p #>> '{}') ~ '^[0-9]{1,12}$' then (p #>> '{}')::bigint between p_min and p_max else false end $$;

create table public.commission_settings (
  studio_id            uuid primary key references public.studios (id) on delete cascade,
  enabled              boolean not null default false,
  tracks_from          date not null,
  period_kind          text not null default 'month' check (period_kind in ('week', 'two_weeks', 'half_month', 'month')),
  -- The first day of a period for week and two_weeks.
  period_anchor        date not null default date '2024-01-01',
  practitioner_access  boolean not null default false,
  revision             integer not null default 1 check (revision > 0),
  updated_at           timestamptz not null default now()
);

create table public.commission_agreements (
  id               uuid primary key default gen_random_uuid(),
  studio_id        uuid not null references public.studios (id) on delete cascade,
  practitioner_id  uuid,
  version          integer not null check (version > 0),
  effective_from   date not null,
  effective_to     date,
  rules            jsonb not null constraint commission_agreements_rules_check check (public.commission_rules_valid(rules)),
  request_id       uuid not null,
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  constraint commission_agreements_studio_rate_check check (practitioner_id is not null or rules->0->'pay'->>'type' <> 'studio'),
  constraint commission_agreements_dates_check check (effective_to is null or effective_to >= effective_from),
  constraint commission_agreements_request_key unique (studio_id, request_id),
  constraint commission_agreements_id_studio_key unique (id, studio_id),
  constraint commission_agreements_practitioner_fk foreign key (practitioner_id, studio_id) references public.practitioners (id, studio_id),
  constraint commission_agreements_actor_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id)
);
create unique index commission_agreements_version_key on public.commission_agreements (studio_id, practitioner_id, version) nulls not distinct;

create table public.visit_contribution_sets (
  id              uuid primary key default gen_random_uuid(),
  studio_id       uuid not null references public.studios (id) on delete cascade,
  appointment_id  uuid not null,
  version         integer not null check (version > 0),
  mode            text not null check (mode in ('own_rates', 'pool')),
  pool_bps        integer check (pool_bps between 0 and 10000),
  split           text not null check (split in ('time', 'equal', 'custom')),
  reason          text check (reason is null or char_length(btrim(reason)) between 1 and 500),
  request_id      uuid not null,
  created_by      uuid not null,
  created_at      timestamptz not null default now(),
  constraint visit_contribution_sets_pool_check check ((mode = 'pool') = (pool_bps is not null)),
  -- A correction says why.
  constraint visit_contribution_sets_why_check check (version = 1 or reason is not null),
  constraint visit_contribution_sets_version_key unique (studio_id, appointment_id, version),
  constraint visit_contribution_sets_request_key unique (studio_id, appointment_id, request_id),
  constraint visit_contribution_sets_id_studio_key unique (id, studio_id),
  constraint visit_contribution_sets_visit_fk foreign key (appointment_id, studio_id) references public.appointments (id, studio_id),
  constraint visit_contribution_sets_actor_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id)
);
create table public.visit_contributions (
  set_id           uuid not null,
  studio_id        uuid not null references public.studios (id) on delete cascade,
  practitioner_id  uuid not null,
  minutes          integer check (minutes between 1 and 1440),
  share_bps        integer check (share_bps between 0 and 10000),
  started_at       timestamptz,
  ended_at         timestamptz,
  primary key (set_id, practitioner_id),
  constraint visit_contributions_times_check check ((started_at is null) = (ended_at is null) and (started_at is null or ended_at > started_at)),
  constraint visit_contributions_set_fk foreign key (set_id, studio_id) references public.visit_contribution_sets (id, studio_id) on delete cascade,
  constraint visit_contributions_practitioner_fk foreign key (practitioner_id, studio_id) references public.practitioners (id, studio_id)
);

create table public.commission_statements (
  id                    uuid primary key default gen_random_uuid(),
  studio_id             uuid not null references public.studios (id) on delete cascade,
  practitioner_id       uuid not null,
  currency              text not null check (currency in ('cad', 'usd')),
  period_start          date not null,
  period_end            date not null,
  earned_cents          bigint not null,
  adjustment_cents      bigint not null,
  brought_forward_cents bigint not null default 0 check (brought_forward_cents <= 0),
  due_cents             bigint not null,
  source_fingerprint    text not null,
  request_id            uuid not null,
  finalized_by          uuid not null,
  finalized_at          timestamptz not null default now(),
  -- Set once, when a balance below zero moves into the next statement.
  carried_into          uuid,
  constraint commission_statements_period_check check (period_end >= period_start),
  constraint commission_statements_due_check check (due_cents = earned_cents + adjustment_cents + brought_forward_cents),
  constraint commission_statements_period_key unique (studio_id, practitioner_id, currency, period_end),
  constraint commission_statements_request_key unique (studio_id, request_id),
  constraint commission_statements_id_studio_key unique (id, studio_id),
  constraint commission_statements_practitioner_fk foreign key (practitioner_id, studio_id) references public.practitioners (id, studio_id),
  constraint commission_statements_actor_fk foreign key (finalized_by, studio_id) references public.practitioners (id, studio_id),
  constraint commission_statements_carried_fk foreign key (carried_into, studio_id) references public.commission_statements (id, studio_id)
);
create table public.commission_statement_lines (
  statement_id      uuid not null,
  studio_id         uuid not null references public.studios (id) on delete cascade,
  -- source event | practitioner. The same key may appear in a later statement as a correction, never twice in one.
  line_key          text not null check (char_length(line_key) between 1 and 200),
  position          integer not null check (position >= 0),
  occurred_on       date not null,
  kind              text not null check (kind in ('earned', 'refund', 'bonus', 'correction')),
  appointment_id    uuid,
  agreement_id      uuid,
  qualifying_cents  bigint not null default 0,
  amount_cents      bigint not null,
  -- How the amount was worked out: rate, tier position, share, service name on the day. No client name, no clinical text.
  detail            jsonb not null default '{}'::jsonb check (jsonb_typeof(detail) = 'object'),
  primary key (statement_id, line_key),
  constraint commission_statement_lines_statement_fk foreign key (statement_id, studio_id) references public.commission_statements (id, studio_id) on delete cascade,
  constraint commission_statement_lines_visit_fk foreign key (appointment_id, studio_id) references public.appointments (id, studio_id),
  constraint commission_statement_lines_agreement_fk foreign key (agreement_id, studio_id) references public.commission_agreements (id, studio_id)
);
create index commission_statement_lines_key_idx on public.commission_statement_lines (studio_id, line_key);

create table public.commission_adjustments (
  id               uuid primary key default gen_random_uuid(),
  studio_id        uuid not null references public.studios (id) on delete cascade,
  practitioner_id  uuid not null,
  currency         text not null check (currency in ('cad', 'usd')),
  kind             text not null check (kind in ('bonus', 'correction')),
  amount_cents     bigint not null check (amount_cents <> 0 and abs(amount_cents) <= 100000000),
  effective_on     date not null,
  reason           text not null check (char_length(btrim(reason)) between 1 and 500),
  -- An adjustment is undone by its exact opposite, once.
  reverses_id      uuid,
  request_id       uuid not null,
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  constraint commission_adjustments_request_key unique (studio_id, request_id),
  constraint commission_adjustments_id_studio_key unique (id, studio_id),
  constraint commission_adjustments_reverses_key unique (reverses_id),
  constraint commission_adjustments_bonus_check check (kind <> 'bonus' or amount_cents > 0 or reverses_id is not null),
  constraint commission_adjustments_practitioner_fk foreign key (practitioner_id, studio_id) references public.practitioners (id, studio_id),
  constraint commission_adjustments_reverses_fk foreign key (reverses_id, studio_id) references public.commission_adjustments (id, studio_id),
  constraint commission_adjustments_actor_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id)
);

create table public.commission_payments (
  id            uuid primary key default gen_random_uuid(),
  studio_id     uuid not null references public.studios (id) on delete cascade,
  statement_id  uuid not null,
  amount_cents  bigint not null check (amount_cents > 0),
  paid_on       date not null,
  method        text not null check (method in ('e_transfer', 'cash', 'cheque', 'payroll', 'other')),
  request_id    uuid not null,
  recorded_by   uuid not null,
  recorded_at   timestamptz not null default now(),
  voided_at     timestamptz,
  voided_by     uuid,
  void_reason   text check (void_reason is null or char_length(btrim(void_reason)) between 1 and 500),
  constraint commission_payments_void_check check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null)),
  constraint commission_payments_request_key unique (studio_id, request_id),
  constraint commission_payments_statement_fk foreign key (statement_id, studio_id) references public.commission_statements (id, studio_id),
  constraint commission_payments_actor_fk foreign key (recorded_by, studio_id) references public.practitioners (id, studio_id),
  constraint commission_payments_voider_fk foreign key (voided_by, studio_id) references public.practitioners (id, studio_id)
);
-- A statement is paid once.
create unique index commission_payments_one_live on public.commission_payments (statement_id) where voided_at is null;

create table public.commission_events (
  id          bigint generated always as identity primary key,
  studio_id   uuid not null references public.studios (id) on delete cascade,
  actor_id    uuid not null,
  action      text not null check (action in ('settings_saved', 'agreement_added', 'contributions_saved', 'adjustment_added',
                                              'statement_finalized', 'payment_recorded', 'payment_voided')),
  subject_id  uuid,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  constraint commission_events_actor_fk foreign key (actor_id, studio_id) references public.practitioners (id, studio_id)
);
create index commission_events_studio_idx on public.commission_events (studio_id, id desc);

-- History cannot be edited. Two changes are allowed: a statement's carried_into, once, and a payment's void, once.
create function public.commission_history_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
declare v_may text[];
begin
  if tg_table_name = 'commission_statements' then
    v_may := array['carried_into'];
  elsif tg_table_name = 'commission_payments' then
    v_may := array['voided_at', 'voided_by', 'void_reason'];
  end if;
  if v_may is not null and to_jsonb(old) ->> v_may[1] is null and to_jsonb(new) ->> v_may[1] is not null
     and to_jsonb(new) - v_may = to_jsonb(old) - v_may then return new; end if;
  raise exception '% is history and cannot be changed', tg_table_name using errcode = '23514';
end;
$$;
do $$
declare t text;
begin
  foreach t in array array['commission_agreements', 'visit_contribution_sets', 'visit_contributions', 'commission_statements',
                           'commission_statement_lines', 'commission_adjustments', 'commission_payments', 'commission_events'] loop
    execute format('create trigger %I before update on public.%I for each row execute function public.commission_history_guard()', t || '_history', t);
  end loop;
end;
$$;

-- Is commission tracking open to this studio? It is part of the Studio plan, so
-- a studio that pays for Solo does not have it. A studio with no paid plan on record (complimentary, internal, test) is
-- decided by the rollout alone.
create function public.commission_available(p_studio_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$ select public.platform_rollout_enabled_for('commissions', p_studio_id)
            and not exists (select 1 from public.hone_team_seat_counts(p_studio_id) c where c.plan = 'solo') $$;

-- Owners only. A practitioner's own earnings are worked out and trimmed on the server (commission_own_source), because the
-- records behind a shared visit also show what a colleague earns.
do $$
declare t text;
begin
  foreach t in array array['commission_settings', 'commission_agreements', 'visit_contribution_sets', 'visit_contributions', 'commission_statements',
                           'commission_statement_lines', 'commission_adjustments', 'commission_payments', 'commission_events'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_studio_owner(studio_id))', t || '_owner_select', t);
  end loop;
end;
$$;
revoke all on sequence public.commission_events_id_seq from public, anon, authenticated, service_role;

revoke execute on function public.commission_rules_valid(jsonb), public.commission_whole_between(jsonb, bigint, bigint), public.commission_history_guard(),
  public.commission_available(uuid) from public, anon, authenticated, service_role;
-- Setting a studio's payment currency refuses while it finds a money table it doesn't know, so the new ones are named here,
-- in both versions of the command. The bodies are 0598's with only those lines added; the rollback puts 0598's back.
-- Stops here, with nothing applied, if a later migration taught the live command another table that this text would forget.
do $$
declare v_new text; v_live text := pg_get_functiondef('public.initialize_studio_payment_jurisdiction_from_history(uuid,text,text,text,text,text,boolean,text[],uuid[])'::regprocedure)
  || pg_get_functiondef('public.initialize_studio_payment_jurisdiction_from_history_v2(uuid,text,text,text,text,text,boolean,text[],uuid[],uuid[],text)'::regprocedure);
begin
  select string_agg(m[1], ', ') into v_new
    from regexp_matches(v_live, 'c_money_universe constant text\[\] := array\[(.*?)\];', 'g') u cross join regexp_matches(u[1], '''(\w+)''', 'g') m
   where m[1] not in ('appointment_payments', 'appointment_settlements', 'client_payment_methods', 'client_pricing',
     'client_stripe_customers', 'manual_fee_charge_attempts', 'payment_charge_attempts', 'payment_recovery_tokens',
     'payment_refund_reviews', 'payment_refunds', 'pending_booking_payment_sessions', 'services', 'sessions',
     'stripe_account_provisioning_attempts', 'stripe_charge_attempts', 'stripe_customer_provisioning_attempts',
     'stripe_disputes', 'stripe_events', 'stripe_payment_audit', 'stripe_refund_attempts', 'stripe_refunds',
     'sale_tax_lines', 'studio_payment_settings', 'studios', 'visit_bills', 'practice_expenses',
     'practice_recurring_expenses', 'practice_external_income', 'practice_budgets', 'practice_finance_settings',
     'practice_stripe_records', 'practice_stripe_reads', 'visit_external_payments');
  if v_new is not null then
    raise exception '0620: the studio currency command already knows %, which this version would forget. Rebuild it from the newest migration that defines it', v_new using errcode = 'check_violation';
  end if;
end;
$$;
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
    'visit_external_payments',
    'commission_adjustments', 'commission_payments', 'commission_statement_lines', 'commission_statements'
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
                 where rv.studio_id = p_studio_id and rv.currency is distinct from v_currency)
     -- 0620: a statement's lines and payments have no currency of their own; they follow their statement.
     or exists (select 1 from public.commission_adjustments ca
                 where ca.studio_id = p_studio_id and ca.currency is distinct from v_currency)
     or exists (select 1 from public.commission_statements cs
                  left join public.commission_statement_lines cl on cl.statement_id = cs.id
                  left join public.commission_payments cp on cp.statement_id = cs.id
                 where cs.studio_id = p_studio_id and cs.currency is distinct from v_currency) then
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
    'visit_external_payments',
    'commission_adjustments', 'commission_payments', 'commission_statement_lines', 'commission_statements'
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
                 where rv.studio_id = p_studio_id and rv.currency is distinct from v_currency)
     -- 0620: a statement's lines and payments have no currency of their own; they follow their statement.
     or exists (select 1 from public.commission_adjustments ca
                 where ca.studio_id = p_studio_id and ca.currency is distinct from v_currency)
     or exists (select 1 from public.commission_statements cs
                  left join public.commission_statement_lines cl on cl.statement_id = cs.id
                  left join public.commission_payments cp on cp.statement_id = cs.id
                 where cs.studio_id = p_studio_id and cs.currency is distinct from v_currency) then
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
