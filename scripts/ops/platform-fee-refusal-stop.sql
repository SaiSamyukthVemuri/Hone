-- STOP between migration 0597 and the application that calls claim_session_payment_with_platform_fee. Reads only, prints counts only.
-- From that application on, a live treatment payment of a US studio is refused unless the studio has a recorded exemption, or an accepted fee that is on
-- while HONE_PLATFORM_FEE is on. While the switch is off, only the exemption counts. A free, complimentary or grandfathered arrangement is no exemption.
-- It fails, so the release stops, while one studio with a live Stripe account or a live card payment would be refused. A studio whose country is not
-- recorded counts too. Before 0597 it fails as well. Run it right before the deployment. Names: platform-fee-refusal-names.sql.
do $$
declare
  v_now integer;
  v_took integer;
  v_later integer;
begin
  perform pg_catalog.set_config('transaction_read_only', 'on', true);
  if pg_catalog.to_regclass('public.studio_platform_fee_exemptions') is null then
    raise exception 'STOP: 0597 is not applied. Without it the new application refuses every live US treatment payment.';
  end if;
  select count(*) filter (where r.at_the_release), count(*) filter (where r.at_the_release and r.took_card), count(*) filter (where not r.at_the_release and not r.took_card)
    into v_now, v_took, v_later
    from (
      -- the rule: begin
      select s.id, s.name,
             coalesce(j.payment_currency = 'usd', p.stripe_account_country = 'US', true)
               or exists (select 1 from public.payment_charge_attempts a where a.studio_id = s.id and a.stripe_livemode and a.currency = 'usd') as at_the_release,
             exists (select 1 from public.payment_charge_attempts a where a.studio_id = s.id and a.stripe_livemode and a.status = 'succeeded') as took_card
        from public.studios s
        left join public.studio_payment_jurisdictions j on j.studio_id = s.id
        left join public.studio_payment_settings p on p.studio_id = s.id and p.stripe_livemode and p.stripe_account_id is not null
       where (p.studio_id is not null or exists (select 1 from public.payment_charge_attempts a where a.studio_id = s.id and a.stripe_livemode))
         and not coalesce((select e.exempt from public.studio_platform_fee_exemptions e where e.studio_id = s.id order by e.position desc limit 1), false)
      -- the rule: end
    ) r;
  if v_now > 0 then
    raise exception 'STOP: % studio(s) would be refused live treatment payments from this release on, % of them already took a live card payment. Do not deploy.', v_now, v_took;
  end if;
  raise notice 'GO: no studio is refused by this release. When HONE_PLATFORM_FEE is on, % Canadian studio(s) without a first card payment must accept the fee first.', v_later;
end $$;
