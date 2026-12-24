-- ORDER: apply this AFTER 0602 and BEFORE the application change ships
-- 0604: a studio that already pays one tax can get a second one: GST first, then PST, QST or RST. The owner must hear about the
-- second one too, also when an email about the first one was already sent for the same renewal. 0602 owes one tax_start email per
-- renewal, so its command could not owe that second email.
-- Two commands for the server only. They change no table, no list, no row and no earlier command. owe_hone_tax_notice and
-- hone_tax_start_was_sent of 0602 stay as they are, so an application that only knows those works the same with this file or without it.
-- How two emails for one renewal stay apart: a tax_start row already has a text that says what it is about, 'renewal:' and the moment
-- of the renewal. This adds the taxes the email announces, as in 'renewal:1800000000:CA-BC/pst'. The rule of 0387 (one row for each
-- purchase, text and kind) then holds for each of them. Taxes that an earlier row for that renewal names are left out first, so a
-- message that Stripe repeats owes nothing new. The purchase is locked first, so two messages at the same moment are read one by one.
-- A tax is written as its place and its type, without a rate, so a new rate of the same tax is not a new tax.
-- A row that 0602's command wrote names no tax, so it counts for none here.
-- Rollback: supabase/rollbacks/0604_tax_start_names_its_taxes.down.sql. It keeps the rows; they stay valid tax_start emails of 0602.
-- Proved in tests/db/subscription-tax-names-0604.db.test.ts.
begin;
set local lock_timeout = '5s';

do $$ begin
  if to_regprocedure('public.owe_hone_tax_notice(uuid,text,text,timestamptz)') is null then
    raise exception '0604 requires 0602' using errcode = '23514';
  end if;
end $$;

create function public.owe_hone_tax_start(p_attempt uuid, p_subscription text, p_renews_at timestamptz, p_taxes text[])
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_new text;
begin
  if coalesce(cardinality(p_taxes), 0) = 0
     or exists (select 1 from unnest(p_taxes) as t(tax) where t.tax is null or t.tax !~ '^[A-Z]{2}(-[A-Z0-9]{1,3})?/[a-z_]{1,40}$') then
    raise exception 'a tax needs its place and its type' using errcode = '22023';
  end if;
  perform 1 from public.hone_signup_attempts a
    where a.id = p_attempt and a.state = 'paid' and a.subscription_id = p_subscription and a.canceled_at is null for update;
  if not found then return false; end if;
  select string_agg(distinct t.tax, ',') into v_new from unnest(p_taxes) as t(tax)
    where not exists (select 1 from public.hone_subscription_notices n
      where n.attempt_id = p_attempt and n.kind = 'tax_start' and n.renews_at = p_renews_at
        and t.tax = any (string_to_array(split_part(n.invoice_id, ':', 3), ',')));
  if v_new is not null then
    insert into public.hone_subscription_notices (attempt_id, invoice_id, kind, renews_at)
      values (p_attempt, 'renewal:' || extract(epoch from p_renews_at)::bigint || ':' || v_new, 'tax_start', p_renews_at);
  end if;
  return true;
end $$;
revoke all on function public.owe_hone_tax_start(uuid,text,timestamptz,text[]) from public, anon, authenticated, service_role;
grant execute on function public.owe_hone_tax_start(uuid,text,timestamptz,text[]) to service_role;

-- The taxes an owner was really told about before this renewal: only emails that were sent.
create function public.hone_taxes_announced(p_attempt uuid, p_renews_at timestamptz) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct t.tax), '{}') from public.hone_subscription_notices n
    cross join lateral unnest(string_to_array(split_part(n.invoice_id, ':', 3), ',')) as t(tax)
    where n.attempt_id = p_attempt and n.kind = 'tax_start' and n.renews_at = p_renews_at and n.sent_at is not null;
$$;
revoke all on function public.hone_taxes_announced(uuid,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.hone_taxes_announced(uuid,timestamptz) to service_role;

commit;
