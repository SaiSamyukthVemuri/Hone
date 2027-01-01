-- ORDER: apply this BEFORE the application change ships
-- 0746 (HON-90, Sam, 16 Dec 2026): the studio owner sets the studio's country and client payment currency in Settings
-- (Canada is cad, the United States is usd). Nothing is inferred and no amount is converted: this file adds two owner
-- commands and three internal helpers, and changes no table and no row. It was 0500 in an earlier draft, never applied.
--
-- NEEDS: 0498/0499 (tax settings), 0597 (platform fee), 0598 (the current from-history command), 0601 (plan for an
-- existing studio). All are in production. It needs none of 0409 to 0731, 0743, 0744, 0728 or 0745.
--
--   get_studio_payment_country_display(studio)   what the Settings page shows.
--   set_studio_payment_country_as_owner(studio, expected, country, prices_confirmed)   the owner's save.
--
-- WHO. Only an active owner of the studio. session_actor_practitioner raises for a stranger, a receptionist or an
-- inactive member; is_studio_owner then refuses a colleague (not_owner). EXECUTE is granted to authenticated only.
--
-- FIRST SAVE (no row yet). Delegated to initialize_studio_payment_jurisdiction_from_history (0214, body of 0598), the one
-- authority for "may this studio start in this pair": with no Stripe trace and no money it initializes; over existing
-- history only when every money row states the chosen currency and every account Stripe reported is in that country.
--
-- CHANGE (a row exists). Refused once the studio has any Stripe trace, money row or Books amount, while the platform fee
-- is on, while tax collection is on, and over configured prices unless the owner confirms them. It fails closed on a
-- money-shaped table it does not know.
--
-- RACE. A compare-and-set on the country the page showed. LOCK ORDER: the studio plan lock (0601), the tax settings lock,
-- then 0214's order: studio NO KEY UPDATE, jurisdiction FOR UPDATE, studio FOR UPDATE. A change also locks the Books
-- settings row before the last one, because the Books budget save takes that row first and the studio second.
--
-- PROVENANCE. source stays 'operator', 0214's only value. The audit row's actor is 'owner:<practitioner id>'.
--
-- Results of set_studio_payment_country_as_owner (out_result):
--   initialized | changed | unchanged          saved, or already this pair
--   stale                                      the stored country is not the one the page showed
--   not_owner | invalid_input
--   prices_unconfirmed                         configured prices exist and were not confirmed
--   refused_payment_account                    change: a Stripe account, attempt, saved card or customer exists
--   refused_payment_history                    change: money is recorded
--   refused_books_history                      change: Books holds amounts
--   refused_platform_fee_on                    change: the owner accepted the platform fee and it is on
--   refused_tax_collection_on                  change: tax collection is on
--   refused_plan_checkout_open                 a plan payment for the other country is open
--   refused_currency_history                   first save: money recorded in another currency
--   refused_account_mismatch                   first save: a Stripe account reported in another country
--   refused_account_unobserved                 first save: a bound live account Stripe has not reported yet
--   refused_needs_review                       anything else that needs Hone support
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.initialize_studio_payment_jurisdiction_from_history(uuid,text,text,text,text,text,boolean,text[],uuid[])') is null
     or to_regprocedure('public.session_actor_practitioner(uuid)') is null
     or to_regprocedure('public.is_studio_owner(uuid)') is null
     or to_regclass('public.studio_payment_jurisdictions') is null
     or to_regclass('public.studio_payment_jurisdiction_changes') is null
     or to_regclass('public.studio_tax_settings') is null
     or to_regclass('public.studio_cancellation_fee_rules') is null
     or to_regclass('public.studio_platform_fee_settings') is null
     or to_regprocedure('public.hone_lock_studio_plan(uuid)') is null
     or to_regclass('public.practice_stripe_records') is null then
    raise exception '0746: an object this migration builds on is missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.set_studio_payment_country_as_owner(uuid,text,text,boolean)') is not null
     or to_regprocedure('public.get_studio_payment_country_display(uuid)') is not null then
    raise exception '0746: the owner country commands already exist' using errcode = 'check_violation';
  end if;
end;
$$;

-- The studio's first Stripe or money trace: 'payment_account', 'payment_history', 'books_history' (amounts entered in
-- Books), 'unlisted_money_table' (a public table with a currency, stripe_account_id or *_cents column that is not in the
-- lists below, so a later gift or package table refuses until it is listed), or null. The lists together are 0598's
-- money-table universe. A session's recorded paid amount (price_paid_cents) is payment history too.
create function public.studio_payment_trace(p_studio_id uuid)
returns text
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  c_account_tables constant text[] := array[
    'client_payment_methods', 'client_stripe_customers', 'payment_recovery_tokens', 'practice_stripe_reads',
    'stripe_account_provisioning_attempts', 'stripe_customer_provisioning_attempts'
  ];
  c_money_tables constant text[] := array[
    'appointment_payments', 'appointment_settlements', 'manual_fee_charge_attempts', 'payment_charge_attempts',
    'payment_refund_reviews', 'payment_refunds', 'pending_booking_payment_sessions', 'practice_stripe_records',
    'sale_tax_lines', 'stripe_charge_attempts', 'stripe_disputes', 'stripe_payment_audit', 'stripe_refund_attempts', 'stripe_refunds',
    'visit_bills', 'visit_external_payments'
  ];
  c_books_tables constant text[] := array[
    'practice_budgets', 'practice_expenses', 'practice_external_income', 'practice_recurring_expenses'
  ];
  -- Prices (services, client_pricing, sessions, studios), the account bindings and the Books target read by themselves
  -- below, and the inbox of Stripe reports, which is neither money nor a binding.
  c_other_tables constant text[] := array[
    'client_pricing', 'practice_finance_settings', 'services', 'sessions', 'stripe_events', 'studio_payment_settings', 'studios'
  ];
  v_table text;
  v_found boolean;
begin
  if exists (
    select 1
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
       and not (c.relname::text = any (c_account_tables || c_money_tables || c_books_tables || c_other_tables))
       and exists (select 1 from pg_catalog.pg_attribute a
                    where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                      and (a.attname in ('currency', 'stripe_account_id')
                           or a.attname::text like '%\_cents' escape '\'))
  ) then
    return 'unlisted_money_table';
  end if;

  if exists (select 1 from public.studio_payment_settings s
              where s.studio_id = p_studio_id and s.stripe_account_id is not null) then
    return 'payment_account';
  end if;
  foreach v_table in array c_account_tables loop
    execute format('select exists (select 1 from public.%I t where t.studio_id = $1)', v_table)
       into v_found using p_studio_id;
    if v_found then
      return 'payment_account';
    end if;
  end loop;
  foreach v_table in array c_money_tables loop
    execute format('select exists (select 1 from public.%I t where t.studio_id = $1)', v_table)
       into v_found using p_studio_id;
    if v_found then
      return 'payment_history';
    end if;
  end loop;
  if exists (select 1 from public.sessions se where se.studio_id = p_studio_id and se.price_paid_cents is not null) then
    return 'payment_history';
  end if;
  foreach v_table in array c_books_tables loop
    execute format('select exists (select 1 from public.%I t where t.studio_id = $1)', v_table)
       into v_found using p_studio_id;
    if v_found then
      return 'books_history';
    end if;
  end loop;
  if exists (select 1 from public.practice_finance_settings f
              where f.studio_id = p_studio_id and f.revenue_target_monthly_cents is not null) then
    return 'books_history';
  end if;
  return null;
end;
$$;

-- 0214's configured-price rule (numbers that mean the studio's currency), plus a fixed cancellation fee tier (0357),
-- which stores cents in notice_value or same_day_value. A tier saved but not enabled still counts.
create function public.studio_has_configured_prices(p_studio_id uuid)
returns boolean
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select exists (select 1 from public.services sv
                  where sv.studio_id = p_studio_id and coalesce(sv.price_cents, 0) > 0)
      or exists (select 1 from public.client_pricing cp where cp.studio_id = p_studio_id)
      or exists (select 1 from public.studios st
                  where st.id = p_studio_id
                    and (coalesce(st.late_cancel_fee_cents, 0) > 0 or coalesce(st.no_show_fee_cents, 0) > 0))
      or exists (select 1 from public.sessions se
                  where se.studio_id = p_studio_id and se.price_paid_cents is not null)
      or exists (select 1 from public.studio_cancellation_fee_rules r
                  where r.studio_id = p_studio_id and (r.notice_mode = 'fixed' or r.same_day_mode = 'fixed'));
$$;

-- Why a saved pair cannot change now: the trace above, 'platform_fee_on' (0597's trigger refuses the change too),
-- 'tax_collection_on', or null. The page and the save both ask here, so they cannot disagree.
create function public.studio_country_change_block(p_studio_id uuid)
returns text
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(
    public.studio_payment_trace(p_studio_id),
    (select 'platform_fee_on' from public.studio_platform_fee_settings f where f.studio_id = p_studio_id and f.enabled),
    (select case when s.collection = 'on' then 'tax_collection_on' end
       from public.studio_tax_settings s where s.studio_id = p_studio_id order by s.version desc limit 1));
$$;

-- What the owner's Settings page shows. No row for anyone who is not an active owner of the studio.
-- change_blocked: studio_country_change_block. With no saved pair a trace still shows, because the first save is
-- then checked against that history.
create function public.get_studio_payment_country_display(p_studio_id uuid)
returns table (payment_country text, payment_currency text, has_prices boolean, change_blocked text)
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_country text;
  v_currency text;
begin
  if p_studio_id is null or public.is_studio_owner(p_studio_id) is not true then
    return;
  end if;
  select j.payment_country, j.payment_currency into v_country, v_currency
    from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id;
  return query select v_country, v_currency, public.studio_has_configured_prices(p_studio_id),
    public.studio_country_change_block(p_studio_id);
end;
$$;

create function public.set_studio_payment_country_as_owner(
  p_studio_id uuid,
  p_expected_country text,
  p_payment_country text,
  p_prices_confirmed boolean
)
returns table (out_result text, out_payment_country text, out_payment_currency text)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  c_reason constant text := 'The studio owner set the country and currency in Settings';
  c_reference constant text := 'owner_settings_country_currency';
  v_actor uuid;
  v_country text := upper(btrim(coalesce(p_payment_country, '')));
  v_expected text := nullif(upper(btrim(coalesce(p_expected_country, ''))), '');
  v_currency text;
  v_confirmed boolean := coalesce(p_prices_confirmed, false);
  v_row public.studio_payment_jurisdictions%rowtype;
  v_block text;
  v_result text;
begin
  v_actor := public.session_actor_practitioner(p_studio_id);
  if public.is_studio_owner(p_studio_id) is not true then
    return query select 'not_owner'::text, null::text, null::text;
    return;
  end if;
  v_currency := case v_country when 'CA' then 'cad' when 'US' then 'usd' end;
  if v_currency is null or (v_expected is not null and v_expected not in ('CA', 'US')) then
    return query select 'invalid_input'::text, null::text, null::text;
    return;
  end if;

  perform public.hone_lock_studio_plan(p_studio_id);
  perform pg_advisory_xact_lock(hashtextextended('studio_tax_settings:' || p_studio_id::text, 0));
  perform 1 from public.studios st where st.id = p_studio_id for no key update;
  select * into v_row from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id for update;

  if v_row.payment_country is distinct from v_expected then
    return query select 'stale'::text, v_row.payment_country, v_row.payment_currency;
    return;
  end if;
  if v_row.payment_country = v_country then
    return query select 'unchanged'::text, v_row.payment_country, v_row.payment_currency;
    return;
  end if;

  -- A plan payment opened for the other country would be taken and then held (0601), so it finishes or closes first.
  if exists (select 1 from public.hone_signup_attempts a
              where a.target_studio_id = p_studio_id and a.state = 'open' and a.payment_country <> v_country
                and (a.held_at is not null or a.last_activity_at > now() - interval '35 minutes')) then
    return query select case when exists (select 1 from public.hone_signup_attempts a
                                            where a.target_studio_id = p_studio_id and a.state = 'open'
                                              and a.payment_country <> v_country and a.held_at is not null)
                             then 'refused_needs_review' else 'refused_plan_checkout_open' end,
                        v_row.payment_country, v_row.payment_currency;
    return;
  end if;

  if v_row.studio_id is null then
    -- 0214's own price list does not know fixed cancellation fee tiers, so the confirmation is checked here first.
    if not v_confirmed and public.studio_has_configured_prices(p_studio_id) then
      return query select 'prices_unconfirmed'::text, null::text, null::text;
      return;
    end if;
    select r.out_result into v_result
      from public.initialize_studio_payment_jurisdiction_from_history(
        p_studio_id, v_country, v_currency, 'owner:' || v_actor::text, c_reason, c_reference, v_confirmed, null, null) r;
    if v_result = 'initialized' then
      return query select 'initialized'::text, v_country, v_currency;
      return;
    end if;
    v_result := case
      when v_result = 'refused_priced_configuration' then 'prices_unconfirmed'
      when v_result in ('refused_currency_history', 'refused_account_mismatch') then v_result
      -- A bound live (or unknown-mode) account Stripe has not reported yet: refreshing the Stripe status records its
      -- country, so the owner can retry. Any other unverified account still needs review.
      when v_result = 'refused_account_unverified'
           and exists (select 1 from public.studio_payment_settings s
                        where s.studio_id = p_studio_id and s.stripe_account_id is not null
                          and s.stripe_account_country is null and s.stripe_livemode is distinct from false)
        then 'refused_account_unobserved'
      else 'refused_needs_review'
    end;
    return query select v_result, null::text, null::text;
    return;
  end if;

  perform 1 from public.practice_finance_settings f where f.studio_id = p_studio_id for update;
  perform 1 from public.studios st where st.id = p_studio_id for update;
  v_block := public.studio_country_change_block(p_studio_id);
  if v_block is not null then
    return query select case v_block when 'payment_account' then 'refused_payment_account'
                                     when 'payment_history' then 'refused_payment_history'
                                     when 'books_history' then 'refused_books_history'
                                     when 'platform_fee_on' then 'refused_platform_fee_on'
                                     when 'tax_collection_on' then 'refused_tax_collection_on'
                                     else 'refused_needs_review' end,
                        v_row.payment_country, v_row.payment_currency;
    return;
  end if;
  if not v_confirmed and public.studio_has_configured_prices(p_studio_id) then
    return query select 'prices_unconfirmed'::text, v_row.payment_country, v_row.payment_currency;
    return;
  end if;

  update public.studio_payment_jurisdictions j
     set payment_country = v_country,
         payment_currency = v_currency,
         source = 'operator',
         verification_reference = c_reference
   where j.studio_id = p_studio_id;
  insert into public.studio_payment_jurisdiction_changes
    (studio_id, from_country, from_currency, to_country, to_currency,
     actor, reason, prices_acknowledged, verification_reference)
  values
    (p_studio_id, v_row.payment_country, v_row.payment_currency, v_country, v_currency,
     'owner:' || v_actor::text, c_reason, v_confirmed, c_reference);
  return query select 'changed'::text, v_country, v_currency;
end;
$$;

-- An unknown money table on this database would refuse every owner, so the apply stops instead.
do $$
begin
  if public.studio_payment_trace(null) is not null then
    raise exception '0746: this database has a money table the file does not list' using errcode = 'check_violation';
  end if;
end;
$$;

-- Supabase's default privileges grant EXECUTE on a new function to anon, authenticated AND service_role, so each is
-- revoked by name before the one caller is granted (the 0129 / 0164 failure class). The helpers run only inside the
-- security definer commands, as their owner.
revoke all on function public.studio_payment_trace(uuid) from public, anon, authenticated, service_role;
revoke all on function public.studio_country_change_block(uuid) from public, anon, authenticated, service_role;
revoke all on function public.studio_has_configured_prices(uuid) from public, anon, authenticated, service_role;
revoke all on function public.get_studio_payment_country_display(uuid) from public, anon, authenticated, service_role;
revoke all on function public.set_studio_payment_country_as_owner(uuid, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.get_studio_payment_country_display(uuid) to authenticated;
grant execute on function public.set_studio_payment_country_as_owner(uuid, text, text, boolean) to authenticated;

comment on function public.studio_payment_trace(uuid) is
  '0746 (HON-90): the studio''s first Stripe trace (payment_account) or recorded money (payment_history) across 0598''s money-table universe and session paid amounts, or Books amounts (books_history), or unlisted_money_table when a money-shaped public table is outside it (fail closed). Internal; no role holds EXECUTE.';
comment on function public.studio_country_change_block(uuid) is
  '0746 (HON-90): why the studio''s saved country cannot change now (a payment trace, Books amounts, an enabled platform fee, tax collection on), or null. Internal; no role holds EXECUTE.';
comment on function public.studio_has_configured_prices(uuid) is
  '0746 (HON-90): 0214''s configured-price rule (service prices, client prices, studio fees, recorded session prices) plus fixed cancellation fee tiers. Internal; no role holds EXECUTE.';
comment on function public.get_studio_payment_country_display(uuid) is
  '0746 (HON-90): the owner''s view of the studio''s country and currency: the saved pair, whether prices are configured, and why a change would be refused. No row unless the caller is an active owner of the studio. authenticated only.';
comment on function public.set_studio_payment_country_as_owner(uuid, text, text, boolean) is
  '0746 (HON-90): the studio owner sets the country (CA or US; currency follows). Compare-and-set on the country the page showed. A first save is delegated to initialize_studio_payment_jurisdiction_from_history (history must agree); a change is refused over any Stripe trace, any recorded money, Books amounts, an enabled platform fee, tax collection on, an open plan payment for the other country, or unconfirmed prices. Audited with actor owner:<practitioner id>. authenticated only.';

commit;
