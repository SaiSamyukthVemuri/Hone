-- ===========================================================================
-- 0458 -- A TOLL-FREE NUMBER IS APPROVED BY ITS TOLL-FREE VERIFICATION (HON-219)
-- ===========================================================================
--
-- A US studio texts from its own toll-free number once the carrier has
-- verified it. Until then the studio has no approved sender, so (with no
-- allowlist entry) it sends no SMS and its clients get email only; that part
-- needs no change, because email reminders and confirmations run on their own.
--
-- What was missing: 0423/0427's resolve_approved_studio_sms_sender approves a
-- sender only through a verified A2P 10DLC campaign binding (0229). A toll-free
-- number is never in an A2P campaign, so an approved toll-free number could
-- never send. 0217 already records toll-free verification for an 8XX number
-- (kind toll_free_verification, derived from the number) with pending,
-- requires_information, approved, rejected and suspended. This migration:
--
--   1. Redefines resolve_approved_studio_sms_sender with ONE added branch: an
--      active sender whose number is toll-free, holding a Messaging Service,
--      with a 0217 toll_free_verification row for THAT sender and THAT number
--      whose status is approved. The 0427 campaign branch is kept byte for
--      byte, the pause still takes the sender away, and the toll-free branch
--      never repeats a row the campaign branch already returned. Nothing about
--      who texts from Hone's shared number changes: that is decided in the
--      application (allowlist), only when this function returns no row.
--   2. Lets a REJECTED registration carry its reason in missing_information
--      (the owner already reads that column), so the owner sees why. The
--      check stays: requires_information must say what is missing, and no
--      other status may carry text. The one writer, record_studio_sms_sender_
--      registration, is restated from 0217 with only its input check changed.
--   3. Carries the STOPs standing on Hone's shared number to a toll-free number
--      in its approval transaction, and to those already approved.
--
-- PRIVILEGES. Both functions are revoked from public, anon, authenticated AND
-- service_role by name and granted back to service_role only, as before. No
-- table grant changes. The only rows written are section 3's carried STOPs
-- (source carried_from_shared), for toll-free senders already approved.
-- ===========================================================================

-- GUARD: a preamble refuses to run unless the hosted record_studio_sms_sender_registration is exactly the 0217 body (md5 of prosrc 865a1728f5cd78d2c79a7f90e7554d8c).
-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)
begin;
set local lock_timeout = '5s';

do $guard$
begin
  if not exists (select 1 from pg_catalog.pg_proc p
                  where p.oid = pg_catalog.to_regprocedure('public.record_studio_sms_sender_registration(uuid,uuid,text,text,text,text,timestamptz)')
                    and pg_catalog.md5(p.prosrc) = '865a1728f5cd78d2c79a7f90e7554d8c') then
    raise exception '0458 refuses to run: record_studio_sms_sender_registration is not the 0217 body';
  end if;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 1. The approval rule, with the toll-free branch
-- ---------------------------------------------------------------------------
create or replace function public.resolve_approved_studio_sms_sender(
  p_studio_id uuid
)
returns table (messaging_service_sid text, phone_number text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select s.messaging_service_sid, s.phone_number
    from public.studio_sms_senders s
    join public.studio_sms_sender_campaign_bindings b
      on b.sender_id = s.id
     and b.studio_id = s.studio_id
   where s.studio_id = p_studio_id
     and s.status = 'active'
     and s.phone_number is not null
     and s.messaging_service_sid is not null
     and b.campaign_status = 'verified'
     and b.phone_number = s.phone_number
     and b.messaging_service_sid = s.messaging_service_sid
     -- 0427: an operator pause (set_studio_sms_pause) takes the sender away until resumed.
     and not public.studio_sms_paused(p_studio_id)
  union all
  -- 0458: a toll-free number is approved by its own toll-free verification, recorded for this sender and this number.
  select s.messaging_service_sid, s.phone_number
    from public.studio_sms_senders s
   where s.studio_id = p_studio_id
     and s.status = 'active'
     and s.phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
     and s.messaging_service_sid is not null
     and exists (select 1
                   from public.studio_sms_sender_registrations r
                  where r.sender_id = s.id
                    and r.studio_id = s.studio_id
                    and r.phone_number = s.phone_number
                    and r.kind = 'toll_free_verification'
                    and r.status = 'approved')
     and not exists (select 1
                       from public.studio_sms_sender_campaign_bindings b
                      where b.sender_id = s.id
                        and b.studio_id = s.studio_id
                        and b.campaign_status = 'verified'
                        and b.phone_number = s.phone_number
                        and b.messaging_service_sid = s.messaging_service_sid)
     and not public.studio_sms_paused(p_studio_id);
$$;

comment on function public.resolve_approved_studio_sms_sender(uuid) is
  'HON-93, HON-219 (0458). The APPROVED sender a studio''s outbound SMS must leave from: its messaging_service_sid AND its number. Approved = status active AND either the sender''s 0229 campaign binding is verified for the same number and Messaging Service, or (0458) the number is toll-free and its 0217 toll_free_verification row for this sender and number is approved; AND (0427) the studio is not paused by an operator. Zero rows means no approved sender; this function never falls back, and only an allowlisted, unpaused studio then texts from Hone''s shared number (decided in the application). Returns a set so a broken one-live-sender invariant surfaces as ambiguity. service_role only.';

revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from public;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from anon;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from authenticated;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from service_role;
grant execute on function public.resolve_approved_studio_sms_sender(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 2. A rejected registration may say why
-- ---------------------------------------------------------------------------
alter table public.studio_sms_sender_registrations
  drop constraint studio_sms_sender_registrations_missing_ck;
alter table public.studio_sms_sender_registrations
  add constraint studio_sms_sender_registrations_missing_ck
    check ((status <> 'requires_information' or missing_information is not null)
           and (missing_information is null or status in ('requires_information', 'rejected'))
           and (missing_information is null or length(btrim(missing_information)) between 1 and 300));

create or replace function public.record_studio_sms_sender_registration(
  p_studio_id          uuid,
  p_expected_sender_id uuid,
  p_expected_phone     text,
  p_status             text,
  p_missing            text,
  p_provider_reference text,
  -- The record the operator's form was showing: its updated_at, or NULL for
  -- "there was no record" (Codex P2 4266275222).
  p_expected_updated_at timestamptz
) returns table (result text, registration_id uuid, kind text, previous_status text)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
-- The output column `kind` shares its name with the table's: SQL names mean columns.
#variable_conflict use_column
declare
  v_live    uuid[];
  v_phones  text[];
  v_kind    text;
  v_missing text := nullif(btrim(p_missing), '');
  v_id      uuid;
  v_prev    text;
  v_prev_at timestamptz;
  v_exists  boolean;
begin
  if p_studio_id is null or p_expected_sender_id is null
     or p_expected_phone is null or p_expected_phone !~ '^\+1[2-9][0-9]{2}[2-9][0-9]{6}$'
     or p_status is null or p_status not in ('pending', 'requires_information', 'approved', 'rejected', 'suspended')
     -- 0458: what is missing is required for requires_information, and a reason may also be given for rejected; never otherwise.
     or (p_status = 'requires_information' and v_missing is null)
     or (v_missing is not null and p_status not in ('requires_information', 'rejected'))
     or (v_missing is not null and length(v_missing) > 300)
     or (p_provider_reference is not null and p_provider_reference !~ '^[A-Za-z0-9_-]{1,64}$') then
    return query select 'invalid_input'::text, null::uuid, null::text, null::text;
    return;
  end if;

  -- The studio's LIVE sender, LOCKED until this transaction ends: a release
  -- or replacement waits for this write, or this write sees it and refuses.
  -- FOR UPDATE, not FOR SHARE (Codex P2 on #844, "serialize concurrent
  -- registration writes"): two operators recording at once now take turns,
  -- so the status each write replaces, and audits, is the one actually there.
  select array_agg(l.id), array_agg(l.phone_number)
    into v_live, v_phones
    from (select s.id, s.phone_number
            from public.studio_sms_senders s
           where s.studio_id = p_studio_id
             and s.status <> 'released'
             for update) l;
  if v_live is null then
    return query select 'no_live_sender'::text, null::uuid, null::text, null::text;
    return;
  end if;
  if cardinality(v_live) > 1 then
    -- 0191's one-live-sender index makes this impossible; refuse, never guess.
    return query select 'ambiguous_live_sender'::text, null::uuid, null::text, null::text;
    return;
  end if;
  -- COMPARE-AND-SET: only the sender the operator verified.
  if v_live[1] <> p_expected_sender_id then
    return query select 'sender_changed'::text, null::uuid, null::text, null::text;
    return;
  end if;
  -- No number yet (off, selecting, provisioning): nothing has been verified.
  if v_phones[1] is null then
    return query select 'sender_has_no_number'::text, null::uuid, null::text, null::text;
    return;
  end if;
  -- ... and only the NUMBER the operator verified, on that same sender.
  if v_phones[1] <> p_expected_phone then
    return query select 'sender_changed'::text, null::uuid, null::text, null::text;
    return;
  end if;

  -- ONLY A NUMBER HONE SERVES (Codex P2 4274747633): an other-NANP member or an
  -- N11 code has no registration kind (lib/sms/nanp.ts, registrationKindFor).
  -- Refused here as well as by the table, for any service-role caller.
  if v_phones[1] ~ '^\+1(242|246|264|268|284|345|441|473|649|658|664|721|758|767|784|809|829|849|868|869|876)' or v_phones[1] ~ '^\+1[2-9]11' then
    return query select 'unsupported_number'::text, null::uuid, null::text, null::text;
    return;
  end if;

  -- The kind is the number's, never the caller's.
  v_kind := case when v_phones[1] ~ '^\+1(800|833|844|855|866|877|888)'
                 then 'toll_free_verification' else 'us_10dlc' end;

  -- The record this write replaces, for the audit trail (Codex P2 4253770080).
  select r.status, r.updated_at into v_prev, v_prev_at
    from public.studio_sms_sender_registrations r
   where r.sender_id = v_live[1] and r.phone_number = v_phones[1] and r.kind = v_kind;
  v_exists := found;

  -- NO LOST UPDATE (Codex P2 4266275222). The sender lock above makes writers
  -- take turns; this makes each one replace only the record its form showed.
  -- A form loaded before another operator's write (or before the first
  -- record, or showing none when one now exists) is refused, not merged: it
  -- would otherwise restore the decision that write replaced.
  if (v_exists and p_expected_updated_at is distinct from v_prev_at)
     or (not v_exists and p_expected_updated_at is not null) then
    return query select 'stale_record'::text, null::uuid, v_kind, v_prev;
    return;
  end if;

  insert into public.studio_sms_sender_registrations as r
    (studio_id, sender_id, phone_number, kind, status, missing_information, provider_reference)
  values
    (p_studio_id, v_live[1], v_phones[1], v_kind, p_status, v_missing, p_provider_reference)
  on conflict (sender_id, phone_number, kind) do update
    set status              = excluded.status,
        missing_information = excluded.missing_information,
        -- EXACTLY what was submitted: an emptied reference CLEARS it
        -- (Codex P2 4253653241). The form prefills the current reference, so
        -- an untouched field keeps it.
        provider_reference  = excluded.provider_reference,
        updated_at          = now()
  returning r.id into v_id;

  return query select 'recorded'::text, v_id, v_kind, v_prev;
end;
$$;

revoke execute on function public.record_studio_sms_sender_registration(uuid, uuid, text, text, text, text, timestamptz) from public;
revoke execute on function public.record_studio_sms_sender_registration(uuid, uuid, text, text, text, text, timestamptz) from anon;
revoke execute on function public.record_studio_sms_sender_registration(uuid, uuid, text, text, text, text, timestamptz) from authenticated;
revoke execute on function public.record_studio_sms_sender_registration(uuid, uuid, text, text, text, text, timestamptz) from service_role;
grant execute on function public.record_studio_sms_sender_registration(uuid, uuid, text, text, text, text, timestamptz) to service_role;

comment on function public.record_studio_sms_sender_registration(uuid, uuid, text, text, text, text, timestamptz) is
  'SMS-SENDER-REG-01 (0217, 0458): records the registration state of the studio''s live sender''s number, compare-and-set on the sender AND number the caller verified (sender_changed otherwise; sender_has_no_number before one is assigned), with the sender row locked; the kind is derived from the number. requires_information must say what is missing; rejected may say why (0458). service_role only.';


-- ---------------------------------------------------------------------------
-- 3. A STOP on the shared number carries over when a TOLL-FREE number is approved
-- ---------------------------------------------------------------------------
-- 0427 copies the STOPs standing on Hone's platform numbers to a studio's own number in the same transaction as the approval, but it
-- reads only the campaign binding. A toll-free number is approved by its toll-free verification (section 1), so without this a STOP
-- sent to the shared number would not block the studio's toll-free number. sms_carry_shared_stops is restated with the resolver's two
-- approval branches (0427's order refusal and once-per-sender marker kept), a trigger on the registration row runs it in the approval transaction, and every
-- toll-free sender already approved when this applies is carried now. If any pre-stack STOP is still unattributed while such a sender
-- exists, the carry refuses and this migration fails: run attribute_legacy_sms_stops first (fail closed).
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
  -- Until Hone's shared number is listed there is nothing to read, so the move is not marked as done: register_sms_platform_number runs
  -- it. The lock makes an approval and a registration at the same moment wait for each other, so one of the two always does the copy.
  lock table public.sms_platform_numbers in share mode;
  if not exists (select 1 from public.sms_platform_numbers x where x.phone_e164 is not null) then
    return 0;
  end if;
  -- 0427's once-per-sender marker, kept: the move happens once per sender and number, so a later refresh carries nothing.
  insert into public.sms_shared_stop_carries (sender_id, sender_e164) values (p_sender_id, v_phone) on conflict do nothing;
  if not found then
    return 0;
  end if;
  -- Appointment sends claim the appointment even when the outbound delivery ledger cannot record a row.
  -- A claimed waitlist message can be in flight, and an unknown delivery may have reached Twilio.
  if not exists (
       select 1 from public.sms_outbound_messages m where m.studio_id = v_studio
         and (m.provider_message_sid is not null or m.status = 'unknown'
           or (m.status = 'claimed' and m.purpose in ('waitlist_invitation', 'waitlist_join_acknowledgement')))
     )
     and not exists (
       select 1 from public.appointments a where a.studio_id = v_studio
         and greatest(a.sms_confirmation_send_attempts, a.sms_reminder_24h_send_attempts, a.sms_reminder_2h_send_attempts) > 0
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

create trigger studio_sms_sender_registrations_carry_shared_stops
  after insert or update of status, phone_number, kind on public.studio_sms_sender_registrations
  for each row execute function public.sms_carry_shared_stops_on_approval();

do $$
declare
  v_sender uuid;
begin
  for v_sender in
    select s.id
      from public.studio_sms_senders s
     where s.status = 'active' and s.phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
       and exists (select 1 from public.studio_sms_sender_registrations r
                    where r.sender_id = s.id and r.studio_id = s.studio_id and r.phone_number = s.phone_number
                      and r.kind = 'toll_free_verification' and r.status = 'approved')
     order by s.id
  loop
    perform public.sms_carry_shared_stops(v_sender);
  end loop;
end $$;

commit;
