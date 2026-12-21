-- ORDER: apply this BEFORE the application change ships
-- 0500 (HON-90, Sam, 16 Dec 2026): the studio owner sets the studio's country and client payment currency in
-- Settings (Canada is cad, the United States is usd), with no support contact. Nothing is inferred and nothing is
-- converted: this file adds two owner commands and two internal helpers, and changes no table and no row.
--
--   get_studio_payment_country_display(studio)   what the Settings page shows: the saved pair, whether the studio has
--                                                 configured prices, and why a change would be refused.
--   set_studio_payment_country_as_owner(studio, expected, country, prices_confirmed)
--                                                 the owner's save. Currency follows the country.
--
-- WHO. Only an active owner of the studio. session_actor_practitioner raises for a stranger, a receptionist or an
-- inactive member; is_studio_owner then refuses a colleague (not_owner). EXECUTE is granted to authenticated only.
--
-- FIRST SAVE (no row yet). Delegated to initialize_studio_payment_jurisdiction_from_history (0214, last redefined in
-- 0446), the one authority for "may this studio start in this pair": with no Stripe trace and no money it initializes;
-- over existing history it initializes only when every money row states the chosen currency and every account Stripe
-- reported is in the chosen country. The owner acknowledges no test-mode evidence, so anything that needs an operator
-- acknowledgement is refused for review. Its refusals are mapped to the owner's result set below.
--
-- CHANGE (a row exists). Refused once the studio has any Stripe trace or any money row (an account's country is fixed
-- and every money row already carries the studio's currency), refused while tax collection is on, and refused over
-- configured prices unless the owner confirms them. The money check reads the whole 0446 money-table universe, not
-- 0214's shorter list, plus a paid amount recorded on a session, and fails closed on a money-shaped table it does not
-- know (0214's F5 rule). Configured prices include fixed cancellation fee tiers (0357), on the first save too.
--
-- RACE. The save is a compare-and-set on the country the page showed (stale otherwise), so two tabs never silently
-- overwrite each other.
--
-- PROVENANCE. The row's source stays 'operator', 0214's only value: set through an audited command. The audit row's
-- actor is 'owner:<practitioner id>', with a fixed reason and reference.
--
-- LOCK ORDER. The studio tax settings advisory lock first (the tax commands take it before writing a settings row
-- that key-shares the studio), then 0214's order: studio NO KEY UPDATE, jurisdiction FOR UPDATE, studio FOR UPDATE.
--
-- Results of set_studio_payment_country_as_owner (out_result):
--   initialized | changed | unchanged          saved, or already this pair
--   stale                                      the stored country is not the one the page showed
--   not_owner | invalid_input
--   prices_unconfirmed                         configured prices exist and were not confirmed
--   refused_payment_account                    change: a Stripe account, attempt, saved card or customer exists
--   refused_payment_history                    change: money is recorded
--   refused_tax_collection_on                  change: tax collection is on
--   refused_currency_history                   first save: money recorded in another currency (conflict)
--   refused_account_mismatch                   first save: a Stripe account reported in another country (conflict)
--   refused_account_unobserved                 first save: a bound live account Stripe has not reported yet
--   refused_needs_review                       anything else that needs Hone support (unverifiable history,
--                                              test-mode evidence, an unknown money table)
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
     or to_regclass('public.studio_cancellation_fee_rules') is null then
    raise exception '0500: an object this migration builds on is missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.set_studio_payment_country_as_owner(uuid,text,text,boolean)') is not null
     or to_regprocedure('public.get_studio_payment_country_display(uuid)') is not null then
    raise exception '0500: the owner country commands already exist' using errcode = 'check_violation';
  end if;
end;
$$;

-- The studio's first Stripe or money trace: 'payment_account', 'payment_history', 'unlisted_money_table' (a public
-- table with a currency, stripe_account_id or *_cents column that is not in the lists below), or null. The three lists
-- together are 0446's money-table universe. A list member that does not exist on this database (for example
-- sale_tax_lines before 0446) is skipped. A session's recorded paid amount (price_paid_cents) is payment history too;
-- sessions stays a price table for 0214's first-save rule.
create function public.studio_payment_trace(p_studio_id uuid)
returns text
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  c_account_tables constant text[] := array[
    'client_payment_methods', 'client_stripe_customers', 'payment_recovery_tokens',
    'stripe_account_provisioning_attempts', 'stripe_customer_provisioning_attempts'
  ];
  c_money_tables constant text[] := array[
    'appointment_payments', 'appointment_settlements', 'manual_fee_charge_attempts', 'payment_charge_attempts',
    'payment_refund_reviews', 'payment_refunds', 'pending_booking_payment_sessions', 'sale_tax_lines',
    'stripe_charge_attempts', 'stripe_disputes', 'stripe_payment_audit', 'stripe_refund_attempts', 'stripe_refunds',
    'visit_bills', 'visit_external_payments'
  ];
  -- Prices (services, client_pricing, sessions, studios), the account bindings checked first below, and the inbox of
  -- Stripe reports, which is neither money nor a binding.
  c_other_tables constant text[] := array[
    'client_pricing', 'services', 'sessions', 'stripe_events', 'studio_payment_settings', 'studios'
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
       and not (c.relname::text = any (c_account_tables || c_money_tables || c_other_tables))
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
    if to_regclass('public.' || v_table) is not null then
      execute format('select exists (select 1 from public.%I t where t.studio_id = $1)', v_table)
         into v_found using p_studio_id;
      if v_found then
        return 'payment_account';
      end if;
    end if;
  end loop;
  foreach v_table in array c_money_tables loop
    if to_regclass('public.' || v_table) is not null then
      execute format('select exists (select 1 from public.%I t where t.studio_id = $1)', v_table)
         into v_found using p_studio_id;
      if v_found then
        return 'payment_history';
      end if;
    end if;
  end loop;
  if exists (select 1 from public.sessions se where se.studio_id = p_studio_id and se.price_paid_cents is not null) then
    return 'payment_history';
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

-- What the owner's Settings page shows. No row for anyone who is not an active owner of the studio.
-- change_blocked: why a change of a saved pair would be refused (payment_account, payment_history,
-- unlisted_money_table, tax_collection_on), or null. With no saved pair a trace still shows, because the first save is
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
  v_blocked text;
begin
  if p_studio_id is null or public.is_studio_owner(p_studio_id) is not true then
    return;
  end if;
  select j.payment_country, j.payment_currency into v_country, v_currency
    from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id;
  v_blocked := public.studio_payment_trace(p_studio_id);
  if v_blocked is null and (select s.collection from public.studio_tax_settings s
                             where s.studio_id = p_studio_id order by s.version desc limit 1) = 'on' then
    v_blocked := 'tax_collection_on';
  end if;
  return query select v_country, v_currency, public.studio_has_configured_prices(p_studio_id), v_blocked;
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
  v_trace text;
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

  perform 1 from public.studios st where st.id = p_studio_id for update;
  v_trace := public.studio_payment_trace(p_studio_id);
  if v_trace is not null then
    return query select case v_trace when 'payment_account' then 'refused_payment_account'
                                     when 'payment_history' then 'refused_payment_history'
                                     else 'refused_needs_review' end,
                        v_row.payment_country, v_row.payment_currency;
    return;
  end if;
  if (select s.collection from public.studio_tax_settings s
       where s.studio_id = p_studio_id order by s.version desc limit 1) = 'on' then
    return query select 'refused_tax_collection_on'::text, v_row.payment_country, v_row.payment_currency;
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
         verification_reference = c_reference,
         updated_at = now()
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

-- Supabase's default privileges grant EXECUTE on a new function to anon, authenticated AND service_role, so each is
-- revoked by name before the one caller is granted (the 0129 / 0164 failure class). The helpers run only inside the
-- security definer commands, as their owner.
revoke all on function public.studio_payment_trace(uuid) from public, anon, authenticated, service_role;
revoke all on function public.studio_has_configured_prices(uuid) from public, anon, authenticated, service_role;
revoke all on function public.get_studio_payment_country_display(uuid) from public, anon, authenticated, service_role;
revoke all on function public.set_studio_payment_country_as_owner(uuid, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.get_studio_payment_country_display(uuid) to authenticated;
grant execute on function public.set_studio_payment_country_as_owner(uuid, text, text, boolean) to authenticated;

comment on function public.studio_payment_trace(uuid) is
  '0500 (HON-90): the studio''s first Stripe trace (payment_account) or recorded money (payment_history) across 0446''s money-table universe and session paid amounts, or unlisted_money_table when a money-shaped public table is outside it (fail closed). Internal; no role holds EXECUTE.';
comment on function public.studio_has_configured_prices(uuid) is
  '0500 (HON-90): 0214''s configured-price rule (service prices, client prices, studio fees, recorded session prices) plus fixed cancellation fee tiers. Internal; no role holds EXECUTE.';
comment on function public.get_studio_payment_country_display(uuid) is
  '0500 (HON-90): the owner''s view of the studio''s country and currency: the saved pair, whether prices are configured, and why a change would be refused. No row unless the caller is an active owner of the studio. authenticated only.';
comment on function public.set_studio_payment_country_as_owner(uuid, text, text, boolean) is
  '0500 (HON-90): the studio owner sets the country (CA or US; currency follows). Compare-and-set on the country the page showed. A first save is delegated to initialize_studio_payment_jurisdiction_from_history (history must agree); a change is refused over any Stripe trace, any recorded money, tax collection on, or unconfirmed prices. Audited with actor owner:<practitioner id>. authenticated only.';

commit;
