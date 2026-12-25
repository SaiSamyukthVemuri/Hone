-- Way back for 0630. Put back the application without the Admin figures first. The money facts can be read from Stripe again.
-- The history of subscriptions and the operator's reviews cannot, so it refuses while a review or an ended subscription is on record.
begin;
set local lock_timeout = '5s';
do $$
begin
  if exists (select 1 from public.hone_invoice_tax_reviews) or exists (select 1 from public.hone_tax_registration_reviews)
    or exists (select 1 from public.hone_subscription_changes where state = 'ended') then
    raise exception '0630 down: reviews or ended subscriptions are on record' using errcode = '23514';
  end if;
end $$;
drop function public.hone_business_people();
drop function public.hone_invoices_without_tax(boolean);
drop function public.hone_business_paid_until();
drop function public.hone_business_money(boolean, timestamptz);
drop function public.sync_hone_subscription_changes(jsonb);
drop function public.record_hone_money(boolean, jsonb);
drop table public.hone_tax_registration_reviews;
drop table public.hone_invoice_tax_reviews;
drop table public.hone_subscription_changes;
drop table public.hone_money_syncs;
drop table public.hone_money_entries;
drop function public.hone_business_records_stay();
commit;
