-- ORDER: apply this BEFORE the application change ships
-- 0630: Hone's own money and the history of its subscriptions, for the operator's Admin pages.
--   1. hone_money_entries: one row for each money fact Stripe reports about a Hone subscription: a paid invoice, a refund, a
--      refund that failed, a dispute that took money and one that gave it back, and the fee Stripe kept. A fact is known by
--      its kind and its Stripe id, so a repeated or late event adds nothing. A row never changes; a correction is a new fact.
--      tax_minor is null when Stripe does not say how much of the amount is tax. It is never written as zero then.
--   2. hone_money_syncs: each comparison with Stripe, so that a page can tell "nothing happened" from "not read yet".
--   3. hone_subscription_changes: what each paying studio's subscription was, from which moment. Appended only when the billing
--      record differs from the last row. No trigger stands on the billing tables, so this can never stop a payment.
--   4. hone_invoice_tax_reviews and hone_tax_registration_reviews: what an operator looked at. They change nothing at Stripe.
--   5. hone_business_people: the active places in studios and when each person last used Hone. No name, no address, no client.
-- Constraint: these tables hold what studios pay Hone, never what clients pay a studio. Their columns are named price_currency and *_minor,
--   as in hone_checkout_consents. initialize_studio_payment_jurisdiction_from_history (0598) refuses every studio while a table it does not
--   know has a column named currency or *_cents, so those names here would stop studios from setting up card payments.
-- No existing table, row, function or privilege changes. Until it is applied, the pages say that the figures are unknown.
-- Rollback: supabase/rollbacks/0630_admin_money_and_periods.down.sql. It refuses while a row exists that Stripe cannot give again.
-- Proved in tests/db/admin-money-0630.db.test.ts.
begin;
set local lock_timeout = '5s';

-- What this file expects to find. With anything else it stops before it changes something.
do $$
declare f record;
begin
  for f in select * from (values
    ('public.hone_admin_subscriptions(uuid)', '939c2680c801558a983a14aae361d59a')) v(name, body) loop
    if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure(f.name)) is distinct from f.body then
      raise exception '0630: % is not the text this file expects to find', f.name using errcode = '23514';
    end if;
  end loop;
  for f in select n.tbl || '.' || c.col as name from (values
    ('hone_checkout_consents', '{accepted_at,attempt_id,id,kind,plan,price_currency,price_minor,subscription_id,user_id}'),
    ('hone_signup_attempts', '{cancel_at,canceled_at,created_at,id,plan,state,studio_id,subscription_id,user_id}'),
    ('practitioners', '{active,created_at,id,role,studio_id,user_id}')) n(tbl, cols), unnest(n.cols::text[]) c(col)
    where not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.' || n.tbl) and a.attname = c.col and a.attnum > 0 and not a.attisdropped) loop
    raise exception '0630: % is missing', f.name using errcode = '23514';
  end loop;
end $$;

create table public.hone_money_entries (
  id              bigint generated always as identity primary key,
  kind            text not null check (kind in ('payment', 'refund', 'refund_failed', 'dispute', 'dispute_won', 'stripe_fee')),
  source_id       text not null check (length(source_id) between 1 and 255),
  live            boolean not null,
  attempt_id      uuid not null,
  invoice_id      text not null check (length(invoice_id) between 1 and 255),
  price_currency  text not null check (price_currency ~ '^[a-z]{3}$'),
  total_minor     bigint not null check (total_minor >= 0),
  tax_minor       bigint check (tax_minor between 0 and total_minor),
  taxes           jsonb not null default '[]' check (jsonb_typeof(taxes) = 'array'),
  tax_off         boolean not null default false,
  paid_until      timestamptz,
  happened_at     timestamptz not null,
  recorded_at     timestamptz not null default now(),
  unique (kind, source_id)
);
comment on column public.hone_money_entries.attempt_id is 'hone_signup_attempts.id. No foreign key: the money stays on record when the purchase is deleted.';
create index hone_money_entries_time on public.hone_money_entries (live, happened_at);

create table public.hone_money_syncs (
  id          bigint generated always as identity primary key,
  live        boolean not null,
  covers_from timestamptz not null,
  covers_to   timestamptz not null,
  ok          boolean not null,
  added       integer not null default 0 check (added >= 0),
  reason      text check (length(reason) <= 200),
  finished_at timestamptz not null default now()
);

create table public.hone_subscription_changes (
  id            bigint generated always as identity primary key,
  attempt_id    uuid not null,
  studio_id     uuid not null,
  state         text not null check (state in ('active', 'past_due', 'paused', 'ended')),
  plan          text not null check (plan in ('solo', 'studio')),
  price_minor   integer check (price_minor >= 0),
  price_currency text not null check (price_currency ~ '^[a-z]{3}$'),
  ends_at       timestamptz,
  changed_at    timestamptz not null,
  recorded_at   timestamptz not null default now()
);
create index hone_subscription_changes_studio on public.hone_subscription_changes (studio_id, id desc);

create table public.hone_invoice_tax_reviews (
  id            bigint generated always as identity primary key,
  invoice_id    text not null check (length(invoice_id) between 1 and 255),
  outcome       text not null check (outcome in ('no_correction', 'needs_correction', 'corrected')),
  note          text check (length(note) <= 500),
  actor_user_id uuid not null,
  reviewed_at   timestamptz not null default now()
);
create index hone_invoice_tax_reviews_invoice on public.hone_invoice_tax_reviews (invoice_id, id desc);

create table public.hone_tax_registration_reviews (
  id                  bigint generated always as identity primary key,
  country             text not null check (country ~ '^[A-Z]{2}$'),
  region              text check (region ~ '^[A-Z0-9]{1,3}$'),
  selling_entity      text not null check (length(btrim(selling_entity)) between 1 and 200),
  registration_type   text not null check (length(btrim(registration_type)) between 1 and 80),
  registration_number text not null check (length(btrim(registration_number)) between 1 and 80),
  effective_on        date not null,
  confirmed_with      text not null check (length(btrim(confirmed_with)) between 1 and 200),
  actor_user_id       uuid not null,
  reviewed_at         timestamptz not null default now()
);

create function public.hone_business_records_stay() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'hone_business_record_is_final' using errcode = '23514';
end $$;
create trigger hone_money_entries_stay before update or delete on public.hone_money_entries for each row execute function public.hone_business_records_stay();
create trigger hone_subscription_changes_stay before update or delete on public.hone_subscription_changes for each row execute function public.hone_business_records_stay();
create trigger hone_invoice_tax_reviews_stay before update or delete on public.hone_invoice_tax_reviews for each row execute function public.hone_business_records_stay();
create trigger hone_tax_registration_reviews_stay before update or delete on public.hone_tax_registration_reviews for each row execute function public.hone_business_records_stay();

alter table public.hone_money_entries enable row level security;
alter table public.hone_money_syncs enable row level security;
alter table public.hone_subscription_changes enable row level security;
alter table public.hone_invoice_tax_reviews enable row level security;
alter table public.hone_tax_registration_reviews enable row level security;
revoke all on public.hone_money_entries, public.hone_money_syncs, public.hone_subscription_changes, public.hone_invoice_tax_reviews,
  public.hone_tax_registration_reviews from public, anon, authenticated, service_role;
grant select, insert on public.hone_money_syncs, public.hone_invoice_tax_reviews, public.hone_tax_registration_reviews to service_role;
grant select on public.hone_subscription_changes to service_role;

create function public.record_hone_money(p_live boolean, p_entries jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  added integer;
begin
  insert into public.hone_money_entries (kind, source_id, live, attempt_id, invoice_id, price_currency, total_minor, tax_minor, taxes, tax_off, paid_until, happened_at)
  select e.kind, e.source_id, p_live, e.attempt_id, e.invoice_id, lower(e.currency), e.total_cents, e.tax_cents, coalesce(e.taxes, '[]'), coalesce(e.tax_off, false),
    e.paid_until, e.happened_at
  from jsonb_to_recordset(p_entries) as e(kind text, source_id text, attempt_id uuid, invoice_id text, currency text, total_cents bigint, tax_cents bigint,
    taxes jsonb, tax_off boolean, paid_until timestamptz, happened_at timestamptz)
  where exists (select 1 from public.hone_signup_attempts a where a.id = e.attempt_id)
  on conflict (kind, source_id) do nothing;
  get diagnostics added = row_count;
  return added;
end $$;

create function public.sync_hone_subscription_changes(p_prices jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  s record;
  last public.hone_subscription_changes;
  added integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('hone_subscription_changes', 0));
  for s in
    select a.id as attempt_id, x.studio_id, x.plan, x.cancel_at, x.canceled_at, x.unpaid_since, a.created_at,
      case x.status when 'canceled' then 'ended' when 'paused' then 'past_due' when 'past_due' then 'past_due' else 'active' end as state,
      coalesce(agreed.price_minor, (p_prices ->> x.plan)::integer) as monthly_cents, coalesce(agreed.price_currency, 'usd') as currency
    from public.hone_admin_subscriptions() x
    join public.hone_signup_attempts a on a.studio_id = x.studio_id and a.subscription_id = x.subscription_id
    left join lateral (
      select c.price_minor, c.price_currency from public.hone_checkout_consents c
      where c.attempt_id = a.id and c.kind = 'recurring_charge' and c.plan = x.plan order by c.accepted_at desc limit 1
    ) agreed on true
  loop
    select * into last from public.hone_subscription_changes c where c.studio_id = s.studio_id order by c.id desc limit 1;
    if last.id is null then
      insert into public.hone_subscription_changes (attempt_id, studio_id, state, plan, price_minor, price_currency, changed_at)
      values (s.attempt_id, s.studio_id, 'active', s.plan, s.monthly_cents, s.currency,
        coalesce((select min(m.happened_at) from public.hone_money_entries m where m.attempt_id = s.attempt_id and m.kind = 'payment'), s.created_at))
      returning * into last;
      added := added + 1;
    end if;
    if (last.state, last.plan, last.price_minor, last.price_currency, last.ends_at)
        is distinct from (s.state, s.plan, s.monthly_cents, s.currency, case when s.state = 'ended' then null else s.cancel_at end) then
      insert into public.hone_subscription_changes (attempt_id, studio_id, state, plan, price_minor, price_currency, ends_at, changed_at)
      values (s.attempt_id, s.studio_id, s.state, s.plan, s.monthly_cents, s.currency, case when s.state = 'ended' then null else s.cancel_at end,
        greatest(last.changed_at, case when s.state = 'ended' then s.canceled_at when s.state = 'past_due' and last.state <> 'past_due' then s.unpaid_since else now() end));
      added := added + 1;
    end if;
  end loop;
  return added;
end $$;

create function public.hone_business_money(p_live boolean, p_since timestamptz)
returns table (id bigint, kind text, source_id text, studio_id uuid, invoice_id text, currency text, total_cents bigint, tax_cents bigint, taxes jsonb,
  tax_off boolean, happened_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.id, m.kind, m.source_id, a.studio_id, m.invoice_id, m.price_currency, m.total_minor, m.tax_minor, m.taxes, m.tax_off, m.happened_at
  from public.hone_money_entries m
  left join public.hone_signup_attempts a on a.id = m.attempt_id
  where m.live = p_live and m.happened_at >= p_since;
$$;

create function public.hone_business_paid_until()
returns table (studio_id uuid, paid_until timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.studio_id, max(m.paid_until)
  from public.hone_money_entries m
  join public.hone_signup_attempts a on a.id = m.attempt_id
  where a.studio_id is not null and m.kind = 'payment'
  group by a.studio_id;
$$;

create function public.hone_invoices_without_tax(p_live boolean)
returns table (invoice_id text, studio_id uuid, currency text, total_cents bigint, paid_at timestamptz, outcome text, note text, reviewed_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.invoice_id, a.studio_id, m.price_currency, m.total_minor, m.happened_at, r.outcome, r.note, r.reviewed_at
  from public.hone_money_entries m
  left join public.hone_signup_attempts a on a.id = m.attempt_id
  left join lateral (
    select v.outcome, v.note, v.reviewed_at from public.hone_invoice_tax_reviews v where v.invoice_id = m.invoice_id order by v.id desc limit 1
  ) r on true
  where m.live = p_live and m.kind = 'payment' and m.tax_off;
$$;

create function public.hone_business_people()
returns table (id uuid, studio_id uuid, person uuid, role text, joined_at timestamptz, last_used_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id, p.studio_id, p.user_id, p.role::text, p.created_at,
    greatest(u.last_sign_in_at, (select max(s.updated_at) from auth.sessions s where s.user_id = p.user_id))
  from public.practitioners p
  join auth.users u on u.id = p.user_id
  where p.active;
$$;

revoke all on function public.hone_business_records_stay() from public, anon, authenticated, service_role;
revoke all on function public.record_hone_money(boolean, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.sync_hone_subscription_changes(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.hone_business_money(boolean, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.hone_business_paid_until() from public, anon, authenticated, service_role;
revoke all on function public.hone_invoices_without_tax(boolean) from public, anon, authenticated, service_role;
revoke all on function public.hone_business_people() from public, anon, authenticated, service_role;
grant execute on function public.record_hone_money(boolean, jsonb) to service_role;
grant execute on function public.sync_hone_subscription_changes(jsonb) to service_role;
grant execute on function public.hone_business_money(boolean, timestamptz) to service_role;
grant execute on function public.hone_business_paid_until() to service_role;
grant execute on function public.hone_invoices_without_tax(boolean) to service_role;
grant execute on function public.hone_business_people() to service_role;

commit;
