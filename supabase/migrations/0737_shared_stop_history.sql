-- 0737. Private proposal for the first shared-to-studio sender transition.
-- ORDER: apply this BEFORE the application change ships
-- Requires 0458, 0507 and 0734. No backfill or replay of an existing approval.
begin;
set local lock_timeout = '5s';

do $$
begin
  if pg_catalog.to_regclass('public.appointment_reminder_deliveries') is null
     or pg_catalog.to_regclass('public.appointment_change_sms_events') is null then
    raise exception '0737: missing 0507 or 0734' using errcode = '23514';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = pg_catalog.to_regprocedure('public.sms_carry_shared_stops(uuid)')
       and pg_catalog.md5(p.prosrc) = '149e782edfab4e3459a222064ce51d9b'
       and p.prosecdef and p.proconfig = array['search_path=pg_catalog, pg_temp']
       and not exists (
         select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          where a.grantee <> p.proowner and a.privilege_type = 'EXECUTE'
       )
  ) then
    raise exception '0737: unexpected shared STOP carry definition or privileges' using errcode = '23514';
  end if;
end;
$$;

create or replace function public.sms_carry_shared_stops(p_sender_id uuid)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_studio uuid;
  v_phone  text;
  v_rows   integer;
begin
  -- 0458: approved by a verified campaign binding (0427) OR by an approved toll-free verification for this sender and number, the
  -- resolver's two branches. The operator pause is not read here: a paused studio still gets the carry, so resuming never skips it.
  select s.studio_id, s.phone_number into v_studio, v_phone
    from public.studio_sms_senders s
   where s.id = p_sender_id
     and s.status = 'active' and s.phone_number is not null and s.messaging_service_sid is not null
     and (exists (select 1 from public.studio_sms_sender_campaign_bindings b
                   where b.sender_id = s.id and b.studio_id = s.studio_id and b.campaign_status = 'verified'
                     and b.phone_number = s.phone_number and b.messaging_service_sid = s.messaging_service_sid)
          or (s.phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
              and exists (select 1 from public.studio_sms_sender_registrations r
                           where r.sender_id = s.id and r.studio_id = s.studio_id and r.phone_number = s.phone_number
                             and r.kind = 'toll_free_verification' and r.status = 'approved')));
  if v_phone is null then
    return 0;
  end if;
  -- Order: until the operator names the shared number (attribute_legacy_sms_stops), a pre-stack STOP has no sender and
  -- blocks every number, this one included, so no studio number is approved before it. The refusal fails the approval transaction.
  if exists (select 1 from public.sms_keyword_events k
              where k.sender_e164 is null and k.kind = 'stop' and k.source = 'legacy_row_opt_out') then
    raise exception 'sms_carry_shared_stops: run attribute_legacy_sms_stops before approving a studio number'
      using errcode = '55000', hint = 'legacy_stops_unattributed';
  end if;
  -- 0427's once-per-sender marker, kept: the move happens once per sender and number, so a later refresh carries nothing.
  insert into public.sms_shared_stop_carries (sender_id, sender_e164) values (p_sender_id, v_phone) on conflict do nothing;
  if not found then
    return 0;
  end if;
  -- Appointment sends claim the appointment even when the outbound delivery ledger cannot record a row.
  -- Waitlist and change texts can leave a claim as their only evidence after a lost reply.
  if not exists (
       select 1 from public.sms_outbound_messages m where m.studio_id = v_studio
         and (m.provider_message_sid is not null or m.status = 'unknown'
           or (m.status = 'claimed' and m.purpose in ('waitlist_invitation', 'waitlist_join_acknowledgement',
                                                       'appointment_cancellation', 'appointment_reschedule')))
     )
     and not exists (
       select 1 from public.appointments a where a.studio_id = v_studio
         and greatest(a.sms_confirmation_send_attempts, a.sms_reminder_24h_send_attempts, a.sms_reminder_2h_send_attempts) > 0
     )
     -- A move projects only the new start's counters. A prepared or released attempt could not have sent.
     and not exists (
       select 1 from public.appointment_reminder_deliveries d
        where d.studio_id = v_studio and d.channel = 'sms'
          and (d.state in ('pending', 'unknown', 'accepted', 'legacy_pending')
            or (d.state in ('legacy_hold', 'legacy_unbounded')
                and (d.attempts > 0 or d.claim_token is not null or d.delivered_at is not null)))
     ) then
    return 0;
  end if;
  -- Keyword writers wait, so no STOP or START on the shared number lands between the read and the copy.
  lock table public.sms_keyword_events in share row exclusive mode;
  insert into public.sms_keyword_events (sender_e164, phone_e164, phone_hash, hash_key_id, kind, source, message_sid, occurred_at)
  select v_phone, st.phone_e164, st.phone_hash, st.hash_key_id, 'stop', 'carried_from_shared', null, st.occurred_at
    from (
      -- One phone is one identity: its hash under a key when it has one (a backfilled row keeps its plaintext too), else the plaintext.
      -- A plaintext row and a hash-only row of the same phone cannot be matched here, so each is read on its own: at worst a STOP its
      -- START lifted under the other spelling is carried, which blocks (fail closed), never sends.
      select distinct on (k.sender_e164, ident)
             k.sender_e164, k.phone_e164, k.hash_key_id, k.phone_hash, k.kind, k.occurred_at,
             coalesce(k.hash_key_id || ':' || pg_catalog.encode(k.phone_hash, 'hex'), k.phone_e164) as ident
        from public.sms_keyword_events k
       where k.sender_e164 in (select x.phone_e164 from public.sms_platform_numbers x where x.phone_e164 is not null)
       order by k.sender_e164, ident, k.seq desc
    ) st
   where st.kind = 'stop'
     and not exists (
       select 1 from public.sms_keyword_events c
        where c.sender_e164 = v_phone and c.source = 'carried_from_shared'
          and coalesce(c.hash_key_id || ':' || pg_catalog.encode(c.phone_hash, 'hex'), c.phone_e164) = st.ident)
   order by st.occurred_at;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;
revoke all privileges on function public.sms_carry_shared_stops(uuid) from public, anon, authenticated, service_role;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = pg_catalog.to_regprocedure('public.sms_carry_shared_stops(uuid)')
       and pg_catalog.md5(p.prosrc) = 'e5c30325aeecd36ee67dce6caaf1875a'
       and p.prosecdef and p.proconfig = array['search_path=pg_catalog, pg_temp']
       and not exists (
         select 1 from pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
          where a.grantee <> p.proowner and a.privilege_type = 'EXECUTE'
       )
  ) then
    raise exception '0737: unexpected shared STOP carry definition or privileges' using errcode = '23514';
  end if;
end;
$$;

commit;
