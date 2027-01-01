-- ORDER: apply this BEFORE the application change ships
-- Requires 0052, 0188, 0212, 0221, 0409, 0449, 0471, 0730, 0731, 0734 and 0735.
-- One slot per existing client notice. No backfill, provider job, plaintext contact or rendered email.
begin;
set local lock_timeout = '5s';

alter table public.email_outbound_messages
  add column notice_event_id uuid,
  add column notice_recovery boolean,
  add column waitlist_entry_id uuid,
  add column waitlist_invitation_id uuid references public.new_client_waitlist_invitations(id) on delete cascade,
  add constraint notice_email_entry_fk foreign key (waitlist_entry_id,studio_id)
    references public.new_client_waitlist_entries(id,studio_id) on delete cascade,
  drop constraint email_outbound_messages_purpose_ck,
  drop constraint email_outbound_messages_subject_ck;
alter table public.email_outbound_messages
  add constraint email_outbound_messages_purpose_ck check (purpose in (
    'appointment_confirmation','appointment_reminder_24h','appointment_reminder_2h','appointment_cancellation',
    'appointment_postcare','appointment_reschedule','waitlist_join_acknowledgement','waitlist_invitation')) not valid,
  add constraint email_outbound_messages_subject_ck check ((case
    when purpose='waitlist_invitation' then appointment_id is null and waitlist_entry_id is not null
      and waitlist_invitation_id is not null and notice_event_id=waitlist_invitation_id
    when purpose='waitlist_join_acknowledgement' then appointment_id is null and waitlist_entry_id is not null
      and waitlist_invitation_id is null and notice_event_id=waitlist_entry_id
    else appointment_id is not null and waitlist_entry_id is null and waitlist_invitation_id is null
      and (purpose<>'appointment_reschedule' or notice_event_id is not null) end) is true) not valid,
  add constraint notice_email_key_ck check (
    (notice_event_id is null)=(notice_recovery is null)
    and (notice_recovery is not true or purpose='appointment_confirmation')
    and (notice_event_id is null or purpose in ('appointment_confirmation','appointment_cancellation',
      'appointment_reschedule','waitlist_join_acknowledgement','waitlist_invitation'))
    and (purpose<>'appointment_confirmation' or notice_event_id is null or notice_event_id=appointment_id)
  ) not valid;
alter table public.email_outbound_messages validate constraint email_outbound_messages_subject_ck;
alter table public.email_outbound_messages validate constraint email_outbound_messages_purpose_ck;
alter table public.email_outbound_messages validate constraint notice_email_key_ck;
create unique index client_notice_email_once on public.email_outbound_messages(studio_id,purpose,notice_event_id)
  where notice_event_id is not null;
create index notice_email_invitation_idx on public.email_outbound_messages(waitlist_invitation_id) where waitlist_invitation_id is not null;
create index notice_email_entry_idx on public.email_outbound_messages(waitlist_entry_id) where waitlist_entry_id is not null;
create function public.notice_email_identity_guard()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op='UPDATE' then
    if row(new.id,new.notice_event_id,new.notice_recovery,new.waitlist_entry_id,new.waitlist_invitation_id)
       is distinct from row(old.id,old.notice_event_id,old.notice_recovery,old.waitlist_entry_id,old.waitlist_invitation_id)
      then raise exception 'retain delivery identity' using errcode='23514'; end if;
  elsif new.waitlist_invitation_id is not null and not exists (
    select 1 from public.new_client_waitlist_invitations i where i.id=new.waitlist_invitation_id
      and i.studio_id=new.studio_id and i.entry_id=new.waitlist_entry_id
  ) then raise exception 'invalid notice subject' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function public.notice_email_identity_guard() from public, anon, authenticated, service_role;
create trigger notice_email_identity_guard before insert or update on public.email_outbound_messages
  for each row execute function public.notice_email_identity_guard();

-- Recovery requires a fresh, consumed portal email addressed to this same person and contact revision.
-- The old links remain usable for their original login purpose only. Never persist an email in the ledger.
alter table public.client_portal_magic_links add column notice_contact_revision uuid;
create function public.bind_notice_email_revision()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if tg_op='UPDATE' then
    if new.studio_id is distinct from old.studio_id or new.client_id is distinct from old.client_id
       or new.email_normalized is distinct from old.email_normalized or new.token_hash is distinct from old.token_hash
       or new.expires_at is distinct from old.expires_at or new.created_at is distinct from old.created_at
       or (old.consumed_at is not null and new.consumed_at is distinct from old.consumed_at)
      then new.notice_contact_revision := null;
      else new.notice_contact_revision := old.notice_contact_revision; end if;
  else
    new.notice_contact_revision := null;
    if new.consumed_at is null then
      select coalesce(r.revision,c.id) into new.notice_contact_revision
        from public.clients c left join public.sms_renewal_revisions r on r.client_id=c.id
       where c.id=new.client_id and c.studio_id=new.studio_id and c.normalized_email=new.email_normalized
         and c.archived_at is null and c.sms_consent_at is not null;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.bind_notice_email_revision() from public, anon, authenticated, service_role;
create trigger bind_notice_email_revision before insert or update on public.client_portal_magic_links
  for each row execute function public.bind_notice_email_revision();

-- Only the original transactional email caller can use this. No phone or message failure grants mail authority.
-- A lost reply after commit consumes this slot. A caller never releases a possibly handed-off notice.
create function public.claim_client_notice_email(
  p_studio_id uuid, p_purpose text, p_subject_id uuid, p_client_id uuid, p_recipient text, p_starts_at timestamptz,
  p_recovery text, p_phone text, p_phone_hashes jsonb, p_key_ids text[]
) returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  a record;
  v_email text := lower(btrim(p_recipient));
  v_event uuid;
  v_appointment uuid;
  v_entry uuid;
  v_invitation uuid;
  v_facts jsonb;
  v_id uuid;
begin
  if p_subject_id is null or p_studio_id is null or p_purpose is null or v_email is null
     or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$'
     or (p_recovery is not null and (p_purpose <> 'appointment_confirmation'
          or p_recovery not in ('outside_sender_scope','destination_blocked','terminal'))) then return null; end if;
  if p_recovery is not null then
    if p_phone is null or p_phone is distinct from public.sms_normalized_phone(p_phone)
       or jsonb_typeof(p_phone_hashes) is distinct from 'array' or array_ndims(p_key_ids) is distinct from 1
       then return null; end if;
    if jsonb_array_length(p_phone_hashes)<>cardinality(p_key_ids)
       or exists (select 1 from jsonb_array_elements(p_phone_hashes) h
                    where jsonb_typeof(h->'key_id') is distinct from 'string' or jsonb_typeof(h->'hash') is distinct from 'string')
       or (select array_agg(distinct h_key_id order by h_key_id) from public.sms_phone_hash_set(p_phone_hashes))
          is distinct from (select array_agg(k order by k) from unnest(p_key_ids) k)
       then return null; end if;
    perform pg_advisory_xact_lock(hashtextextended('sms_keyword:'||p_phone,0));
  end if;

  if p_purpose in ('appointment_confirmation','appointment_cancellation','appointment_reschedule') then
    if p_client_id is null or p_starts_at is null then return null; end if;
    select m.id,m.status,m.starts_at,m.created_at,m.cancellation_kind,m.confirmation_sent_at,m.confirmation_claimed_at,
           m.sms_confirmation_sent_at,c.id as client_id,c.email,c.first_visit_isolated_at,c.pending_email,
           c.sms_phone,c.sms_consent_at,c.sms_opted_out_at,
           c.sms_opt_out_source,s.send_confirmation_emails,coalesce(r.revision,c.id) as revision
      into a from public.appointments m
      join public.studios s on s.id=m.studio_id
      join public.clients c on c.studio_id=m.studio_id and c.id=m.client_id
      left join public.sms_renewal_revisions r on r.client_id=c.id
     where m.id=p_subject_id and m.studio_id=p_studio_id and m.client_id=p_client_id and c.archived_at is null
       and m.starts_at=p_starts_at for share of m,c,s;
    if not found or v_email is distinct from lower(btrim(case when p_purpose='appointment_confirmation'
                    and p_recovery is null and a.first_visit_isolated_at is not null
                  then coalesce(a.email,a.pending_email) else a.email end)) then return null; end if;
    v_appointment := a.id;
    if p_purpose='appointment_confirmation' then
      if a.status<>'confirmed' or a.send_confirmation_emails is not true or a.confirmation_sent_at is not null
         or a.confirmation_claimed_at is not null or a.created_at<clock_timestamp()-interval '30 minutes'
         or exists (select 1 from public.email_outbound_messages e where e.studio_id=p_studio_id
                    and e.appointment_id=a.id and e.purpose=p_purpose) then return null; end if;
      v_event := a.id;
    elsif p_purpose='appointment_cancellation' then
      if a.status<>'cancelled' or a.cancellation_kind='rescheduled' then return null; end if;
      select d.id into v_event from public.appointment_audit d where d.studio_id=p_studio_id and d.appointment_id=a.id
        and d.action='cancelled' and d.details->>'source' in ('practitioner_action','receptionist_action')
        and d.created_at>clock_timestamp()-interval '30 minutes' order by d.created_at desc,d.id desc limit 1;
    else
      if a.status<>'confirmed' then return null; end if;
      select d.id into v_event from public.appointment_audit d where d.studio_id=p_studio_id and d.appointment_id=a.id
        and d.action in ('moved','moved_and_reassigned') and d.details->>'source' in ('internal_move_reassign_command','receptionist_move_command')
        and (d.details->>'new_starts_at')::timestamptz=a.starts_at
        and d.created_at>clock_timestamp()-interval '30 minutes' order by d.created_at desc,d.id desc limit 1;
    end if;
  elsif p_purpose='waitlist_join_acknowledgement' then
    if p_client_id is not null or p_starts_at is not null then return null; end if;
    select e.id into v_entry from public.new_client_waitlist_entries e
     where e.studio_id=p_studio_id and e.id=p_subject_id and e.email_normalized=v_email and e.source='public_booking'
       and e.status='waiting' and e.joined_at>clock_timestamp()-interval '30 minutes' for share;
    v_event := v_entry;
  elsif p_purpose='waitlist_invitation' then
    if p_client_id is not null or p_starts_at is not null then return null; end if;
    select i.id,e.id into v_invitation,v_entry from public.new_client_waitlist_invitations i
      join public.new_client_waitlist_entries e on e.id=i.entry_id and e.studio_id=i.studio_id
     where i.id=p_subject_id and i.studio_id=p_studio_id and e.email_normalized=v_email and e.status='invited'
       and i.redeemed_at is null and i.released_at is null and i.expired_at is null and i.expires_at>clock_timestamp()
       for share of i,e;
    v_event := v_invitation;
  end if;
  if v_event is null then return null; end if;

  if p_recovery is not null then
    if a.starts_at<=clock_timestamp() or a.sms_confirmation_sent_at is not null
       or a.sms_phone is distinct from p_phone or a.sms_consent_at is null
       or a.sms_opted_out_at is not null or a.sms_opt_out_source is not null
       or not exists (
          select 1 from public.client_portal_magic_links l
           where l.studio_id=p_studio_id and l.client_id=p_client_id and l.email_normalized=v_email
             and l.notice_contact_revision=a.revision and l.created_at>clock_timestamp()-interval '30 minutes'
             and a.sms_consent_at<=l.created_at
             and l.consumed_at between l.created_at and a.created_at and l.consumed_at<l.expires_at
             and l.expires_at>clock_timestamp()
       ) or exists (
          select 1 from public.appointment_change_sms_events e
           where e.studio_id=p_studio_id and e.appointment_id=a.id and e.successor
       ) then return null; end if;
    v_facts := public.sms_send_permission_facts(p_studio_id,p_phone,null,p_phone_hashes,p_key_ids);
    if v_facts->>'phone' is distinct from p_phone or v_facts->'keyring_gap' is distinct from 'false'::jsonb
       or v_facts->'withdrawn' is distinct from 'false'::jsonb
       or exists (select 1 from public.clients c where c.sms_phone=p_phone
                    and (c.sms_opted_out_at is not null or c.sms_opt_out_source is not null))
       or exists (select 1 from public.new_client_waitlist_entries w
                   where public.sms_normalized_phone(w.phone)=p_phone
                     and (w.sms_opted_out_at is not null or w.sms_opt_out_source is not null))
       or (public.sms_send_permission_facts(null,p_phone,null,p_phone_hashes,p_key_ids)
           ->'shared_stop_accounts') is distinct from '[]'::jsonb
       or jsonb_typeof(v_facts->'keywords') is distinct from 'array'
       or exists (select 1 from jsonb_array_elements(v_facts->'keywords') k where k->'stop_stands' is distinct from 'false'::jsonb)
       then return null; end if;
    -- The only pre-claim skips accepted here are scoped, definitive route refusals from the caller.
    -- Otherwise require recorded terminal evidence. A missing, delayed or contradictory receipt is never a failure.
    if exists (select 1 from public.sms_outbound_messages m where m.studio_id=p_studio_id and m.appointment_id=a.id
                and m.purpose in ('appointment_confirmation','appointment_reschedule')
                and m.status not in ('refused','undelivered','failed'))
       or (p_recovery='terminal' and not exists (
          select 1 from public.sms_outbound_messages m
            join public.sms_send_destinations d on d.message_id=m.id and d.studio_id=m.studio_id
           where m.studio_id=p_studio_id and m.appointment_id=a.id and d.destination_digest=public.sms_destination_digest(p_phone)
            and m.purpose='appointment_confirmation' and m.status in ('refused','undelivered','failed')
       )) then return null; end if;
  end if;
  insert into public.email_outbound_messages(
    studio_id,purpose,appointment_id,notice_event_id,notice_recovery,waitlist_entry_id,waitlist_invitation_id
  ) values (p_studio_id,p_purpose,v_appointment,v_event,p_recovery is not null,v_entry,v_invitation)
  on conflict (studio_id,purpose,notice_event_id) where notice_event_id is not null do nothing returning id into v_id;
  if v_id is null then return null; end if;
  return jsonb_build_object('id',v_id,'recovery',p_recovery is not null);
end $$;
revoke all on function public.claim_client_notice_email(uuid,text,uuid,uuid,text,timestamptz,text,text,jsonb,text[])
  from public, anon, authenticated, service_role;
grant execute on function public.claim_client_notice_email(uuid,text,uuid,uuid,text,timestamptz,text,text,jsonb,text[])
  to service_role;
commit;
