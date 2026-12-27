-- The studios behind the counts of platform-fee-refusal-stop.sql. Reads only. Needs 0597.
-- Names: for the owner's screen only, in the Supabase SQL editor. Never save, export or paste the answer.
select r.id, r.name, case when r.at_the_release then 'from this release on' else 'when HONE_PLATFORM_FEE is on, until its owner accepts' end as refused, r.took_card as already_took_a_card_payment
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
  ) r
 where r.at_the_release or not r.took_card
 order by r.at_the_release desc, r.name;
