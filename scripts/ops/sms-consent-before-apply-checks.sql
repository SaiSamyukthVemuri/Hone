-- Four read-only checks for the operator, BEFORE the eleven text-consent migrations (0409 to 0731) are applied to production.
-- Every answer is a count. No client, studio, number or message is returned. What each answer means: docs/runbooks/sms-p0-activation.md, section 1d.

-- 1. Active senders that are already approved: a toll-free number with an approved verification, or a verified campaign.
select count(*) filter (where t.toll_free) as approved_toll_free,
       count(*) filter (where t.campaign) as verified_campaign,
       count(*) filter (where t.toll_free or t.campaign) as approved_senders
  from (
    select s.phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
           and exists (select 1 from public.studio_sms_sender_registrations r
                        where r.sender_id = s.id and r.studio_id = s.studio_id and r.phone_number = s.phone_number
                          and r.kind = 'toll_free_verification' and r.status = 'approved') as toll_free,
           exists (select 1 from public.studio_sms_sender_campaign_bindings b
                    where b.sender_id = s.id and b.studio_id = s.studio_id and b.phone_number = s.phone_number
                      and b.messaging_service_sid = s.messaging_service_sid and b.campaign_status = 'verified') as campaign
      from public.studio_sms_senders s
     where s.status = 'active' and s.phone_number is not null and s.messaging_service_sid is not null
  ) t;

-- 2. STOP stamps that 0410 will copy without knowing which number received them. stops_to_copy is the number of ledger rows it will write.
select count(*) filter (where x.kind = 'client') as client_stamps,
       count(*) filter (where x.kind = 'waitlist') as waitlist_stamps,
       count(distinct (x.phone, x.stopped_at)) as stops_to_copy
  from (
    select 'client' as kind, public.sms_normalized_phone(c.phone) as phone, c.sms_opted_out_at as stopped_at
      from public.clients c where c.sms_opted_out_at is not null and c.sms_opt_out_source = 'twilio_stop'
    union all
    select 'waitlist', public.sms_normalized_phone(w.phone), w.sms_opted_out_at
      from public.new_client_waitlist_entries w where w.sms_opted_out_at is not null and w.sms_opt_out_source = 'twilio_stop'
  ) x
 where x.phone is not null;

-- 3. Senders whose set-up has begun and has no finished number. being_set_up must be 0 before 0650: a set-up that ends after it leaves a
-- number with no recorded owner. A crashed set-up stays in this count, so report it and settle it first. After 0650 another try is refused
-- until the studio has its own Twilio account, unless its number was already saved here.
select count(*) filter (where s.status = 'provisioning') as being_set_up,
       count(*) filter (where s.status in ('selecting', 'error')) as waiting_for_another_try,
       count(*) as mid_provisioning
  from public.studio_sms_senders s
 where s.status in ('selecting', 'provisioning', 'error');

-- 4. Waitlist entries whose text permission the studio recorded. After 0410 their invitation goes by email instead of text.
select count(*) as recorded_by_the_studio,
       count(*) filter (where w.status <> 'removed' and w.sms_opted_out_at is null and st.send_waitlist_invitation_sms) as texted_today
  from public.new_client_waitlist_entries w
  join public.studios st on st.id = w.studio_id
 where w.sms_consent_at is not null and w.sms_consent_source = 'practitioner';
