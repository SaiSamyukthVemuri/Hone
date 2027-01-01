-- 0410 DOWN: drop the STOP/START ledger and its two functions, and restore 0207's waitlist invitation claim. Roll the APPLICATION back first (it calls record_sms_keyword and
-- sms_send_permission_facts). Client and waitlist opt-out stamps were never changed by 0410 and stay as they are.
-- WARNING: dropping the ledger forgets every START. The pre-0410 application reads row stamps only, so this REFUSES while any hold exists,
-- any STOP other than the rows 0410 copied from those stamps, or any copied STOP whose stamp is gone (the client was deleted, or the number
-- changed since): the ledger is then the only record that this number said STOP.
-- IDEMPOTENT.
begin;
set local lock_timeout = '5s';

do $$
begin
  if pg_catalog.to_regclass('public.sms_keyword_events') is not null then
    -- Constraint: no stamp may go between this check and the drop. Dropping the holds takes this lock on both tables anyway.
    lock table public.clients, public.new_client_waitlist_entries in access exclusive mode;
    lock table public.sms_keyword_events in access exclusive mode;
    if exists (select 1 from public.sms_keyword_events where kind = 'stop' and source <> 'legacy_row_opt_out') then
      raise exception '0410 rollback refused: a STOP is recorded only in the ledger' using errcode = '55000';
    end if;
    if exists (
      select 1 from public.sms_keyword_events k
       where k.kind = 'stop'
         and not exists (select 1 from public.clients c
                          where c.sms_opt_out_source = 'twilio_stop' and c.sms_opted_out_at = k.occurred_at
                            and public.sms_normalized_phone(c.phone) = k.phone_e164)
         and not exists (select 1 from public.new_client_waitlist_entries w
                          where w.sms_opt_out_source = 'twilio_stop' and w.sms_opted_out_at = k.occurred_at
                            and public.sms_normalized_phone(w.phone) = k.phone_e164)
    ) then
      raise exception '0410 rollback refused: a copied STOP no longer has its client or waitlist stamp' using errcode = '55000';
    end if;
  end if;
  if pg_catalog.to_regclass('public.sms_stop_holds') is not null then
    lock table public.sms_stop_holds in access exclusive mode;
    if exists (select 1 from public.sms_stop_holds) then
      raise exception '0410 rollback refused: a STOP is still held' using errcode = '55000';
    end if;
  end if;
end;
$$;

drop function if exists public.sms_send_permission_facts(uuid, text, timestamptz);
drop function if exists public.sms_stop_event_state(text);
drop function if exists public.record_sms_provider_stop(text, text);
drop function if exists public.record_sms_keyword(text, text, text, text);
drop function if exists public.record_sms_stop_holds(text, timestamptz, uuid[], uuid[]);
drop table if exists public.sms_stop_holds;
drop function if exists public.sms_stop_holds_guard();
drop table if exists public.sms_inbound_receipts;
drop table if exists public.sms_keyword_events;
drop function if exists public.sms_keyword_events_guard();

-- Restore 0207's claim_waitlist_invitation_sms verbatim (owner attestations sendable again).
create or replace function public.claim_waitlist_invitation_sms(
  p_studio_id     uuid,
  p_invitation_id uuid
) returns table (
  result             text,
  message_id         uuid,
  phone              text,
  sms_consent_at     timestamptz,
  sms_opted_out_at   timestamptz,
  mobile_verified_at timestamptz,
  expires_at         timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_inv     record;
  v_entry   record;
  v_enabled boolean;
  v_id      uuid;
begin
  if p_studio_id is null or p_invitation_id is null then
    return query select 'invalid_input'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  -- FOR NO KEY UPDATE, held to commit (0207). Exclusive among claimers AND
  -- lifecycle commands (redeem, decline, release, expire, close all UPDATE
  -- this row): a mid-flight one is waited for and then seen, and one that
  -- arrives later waits for this claim. Claimers of one invitation run one at
  -- a time, so liveness and the clock below are decided while holding the
  -- only right to insert this invitation's row -- nothing can wait between
  -- that decision and the insert. 0206's FOR SHARE let two claimers decide at
  -- once; the second then waited at the unique index and, if the first rolled
  -- back after expiry, inserted without re-deciding. KEY SHARE (foreign-key
  -- checks) is not blocked.
  select i.id, i.entry_id, i.expires_at, i.redeemed_at, i.expired_at,
         i.released_at, i.declined_at, i.closed_at
    into v_inv
    from public.new_client_waitlist_invitations i
   where i.id = p_invitation_id
     and i.studio_id = p_studio_id
     for no key update;

  if not found then
    return query select 'not_found'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  -- The 0192 liveness predicate, plus 0201's closed_at, plus the clock: an
  -- invitation that has lapsed but not yet been swept is not live either.
  if v_inv.redeemed_at is not null or v_inv.expired_at is not null
     or v_inv.released_at is not null or v_inv.declined_at is not null
     or v_inv.closed_at is not null
     or v_inv.expires_at <= clock_timestamp() then
    return query select 'not_live'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  select s.send_waitlist_invitation_sms into v_enabled
    from public.studios s
   where s.id = p_studio_id;

  if v_enabled is distinct from true then
    return query select 'studio_disabled'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  select e.phone, e.sms_consent_at, e.sms_opted_out_at, e.mobile_verified_at
    into v_entry
    from public.new_client_waitlist_entries e
   where e.id = v_inv.entry_id
     and e.studio_id = p_studio_id;

  if not found then
    return query select 'not_found'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  insert into public.sms_outbound_messages (studio_id, purpose, waitlist_invitation_id)
  values (p_studio_id, 'waitlist_invitation', p_invitation_id)
  on conflict (waitlist_invitation_id) where waitlist_invitation_id is not null
  do nothing
  returning id into v_id;

  if v_id is null then
    return query select 'already_claimed'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  return query select 'claimed'::text, v_id, v_entry.phone,
    v_entry.sms_consent_at, v_entry.sms_opted_out_at,
    v_entry.mobile_verified_at, v_inv.expires_at;
end;
$$;

revoke execute on function public.claim_waitlist_invitation_sms(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_waitlist_invitation_sms(uuid, uuid) to service_role;

commit;
