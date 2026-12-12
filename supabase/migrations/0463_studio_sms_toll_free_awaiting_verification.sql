-- ===========================================================================
-- 0463 -- A TOLL-FREE NUMBER WAITS FOR ITS VERIFICATION OUTSIDE THE LEASE (HON-219)
-- ===========================================================================
--
-- A US studio's own number is a toll-free number, and a carrier blocks every
-- text from a toll-free number until its verification is approved (Twilio
-- error 30032; pending numbers have been blocked since 31 Jan 2024). 0191's
-- `active` is a proof that the number sent a test text, so a freshly bought
-- toll-free number cannot reach it. Before this file it stayed in
-- `provisioning`, holding a lease meant for a round trip of seconds, through a
-- review that takes days.
--
-- This migration:
--
--   1. Adds the sender status `awaiting_verification`: bought, attached to the
--      studio's own Messaging Service, the claim finished, holding no lease.
--      A CHECK holds that such a row carries the number, both SIDs and the
--      provisioned time, and that its number is toll-free.
--   2. Adds carrier_verified_at, write-once, and restates 0191's readiness
--      CHECK so `active` is proven by a passed test text OR, for a toll-free
--      number only, by the carrier's approval recorded at activation. A
--      carrier-approved toll-free number is the stronger proof: the carrier
--      has reviewed the business, the opt-in and the sample messages.
--   3. Restates 0191's transition guard with three added moves
--      (provisioning -> awaiting_verification, awaiting_verification -> active,
--      awaiting_verification -> releasing) and carrier_verified_at write-once.
--      Every other rule is 0191's, byte for byte.
--   4. park_studio_sms_toll_free_for_verification: 0191's finalize for a
--      toll-free number, fenced by the same lease generation. It records the
--      provider resources and moves the row to awaiting_verification. No test
--      text is sent or recorded.
--   5. activate_verified_studio_sms_sender: moves awaiting_verification to
--      active, stamping carrier_verified_at, only while the row is still the
--      sender and number expected and 0217 holds an APPROVED
--      toll_free_verification for that sender and that number. The daily
--      sweep calls it right after it records the approval, so texting starts
--      on its own once the number is approved and the studio has texting
--      turned on (the owner decision of 12 Dec).
--   6. Restates 0429's studio_sms_campaign_sweep_batch so the daily sweep
--      also reads awaiting_verification senders. That is how their
--      verification status reaches 0217 and the owner's card.
--
-- WHAT THIS IS NOT. No provider call, no row written, no send path changed.
-- resolve_approved_studio_sms_sender (0458) still approves only `active`
-- rows with an approved verification, so an awaiting_verification studio
-- sends no SMS, and a later rejection or suspension stops an active one.
--
-- PRIVILEGES. Every function is revoked from public, anon, authenticated and
-- service_role by name and granted to service_role only. No table grant
-- changes.
--
-- NUMBERING. 0463, claimed by OPS for the us-texting lane on 12 Dec 2026. It
-- sits above every number held by an open PR (0448-0462), so it applies after
-- 0458 and 0429, in any order relative to the others.
-- ===========================================================================

-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. The status and its readiness check
-- ---------------------------------------------------------------------------
alter table public.studio_sms_senders
  drop constraint studio_sms_senders_status_check;
alter table public.studio_sms_senders
  add constraint studio_sms_senders_status_check
  check (status in (
    'off', 'selecting', 'provisioning', 'awaiting_verification', 'active',
    'suspended', 'error', 'releasing', 'released'
  ));

alter table public.studio_sms_senders
  add constraint studio_sms_senders_awaiting_verification_check
  check (
    status <> 'awaiting_verification'
    or (
      phone_number              is not null
      and phone_number_sid      is not null
      and messaging_service_sid is not null
      and provisioned_at        is not null
      and phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
    )
  );

alter table public.studio_sms_senders
  add column carrier_verified_at timestamptz;

alter table public.studio_sms_senders
  add constraint studio_sms_senders_carrier_verified_toll_free_check
  check (
    carrier_verified_at is null
    or phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
  );

-- 0191's readiness CHECK, with the toll-free carrier approval as the second proof.
alter table public.studio_sms_senders
  drop constraint studio_sms_senders_active_readiness_check;
alter table public.studio_sms_senders
  add constraint studio_sms_senders_active_readiness_check
  check (
    status <> 'active'
    or (
      phone_number          is not null
      and phone_number_sid  is not null
      and messaging_service_sid is not null
      and provisioned_at    is not null
      and (last_test_ok_at is not null or carrier_verified_at is not null)
    )
  );

-- ---------------------------------------------------------------------------
-- 2. The transition guard, restated with the three added moves
-- ---------------------------------------------------------------------------
create or replace function public.studio_sms_senders_transition_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.studio_id is distinct from old.studio_id
     or new.provider is distinct from old.provider
     or new.created_at is distinct from old.created_at then
    raise exception
      'studio_sms_senders: id, studio_id, provider and created_at are immutable'
      using errcode = 'check_violation';
  end if;

  -- INVARIANT 2, AND THE REASON THIS FILE EXISTS. Once a claim key is set it
  -- can never change or be cleared. A retry after a lost finalize therefore
  -- CANNOT mint a fresh key, so it can never lose the handle on a resource the
  -- previous attempt may already have purchased. Minting a second key is
  -- precisely the gesture that buys a second billable number.
  if old.provisioning_claim_key is not null
     and new.provisioning_claim_key is distinct from old.provisioning_claim_key then
    raise exception
      'studio_sms_senders: the provisioning claim key is write-once; a retry must reuse it so an already-purchased number is reconciled rather than re-bought'
      using errcode = 'check_violation';
  end if;

  -- The claim INSTANT is a liveness LEASE, not evidence, and is the one part of
  -- the claim that may move -- forward only, when a stale attempt is taken
  -- over. Splitting it from the key is deliberate: the KEY is the identity of
  -- the attempt and must never change, or reconciliation loses the handle on a
  -- purchased number; the LEASE is "someone is working on this right now" and
  -- has to be refreshable or a crashed attempt would wedge the studio forever.
  if old.provisioning_claim_at is not null
     and new.provisioning_claim_at < old.provisioning_claim_at then
    raise exception
      'studio_sms_senders: the provisioning lease moves forward only; backdating it would let a stale attempt masquerade as live'
      using errcode = 'check_violation';
  end if;

  -- A generation that could go backwards would hand a displaced worker its
  -- fence back, which is the entire failure this token exists to close.
  if new.provisioning_lease_generation < old.provisioning_lease_generation then
    raise exception
      'studio_sms_senders: the lease generation is monotonic; rewinding it would re-arm a worker that was already displaced'
      using errcode = 'check_violation';
  end if;

  if old.provisioning_claim_by_practitioner_id is not null
     and new.provisioning_claim_by_practitioner_id
         is distinct from old.provisioning_claim_by_practitioner_id then
    raise exception
      'studio_sms_senders: the owner who opened an attempt is recorded once and is not rewritten by a later retry'
      using errcode = 'check_violation';
  end if;

  -- The bound number is write-once. Changing it mid-attempt is exactly how a
  -- displaced worker and its successor buy two different numbers under one
  -- claim.
  if old.claimed_phone_number is not null
     and new.claimed_phone_number is distinct from old.claimed_phone_number then
    raise exception
      'studio_sms_senders: claimed_phone_number is write-once; an attempt is for ONE number, and changing it is how one claim buys two'
      using errcode = 'check_violation';
  end if;

  -- Provider resource identifiers are write-once too. Overwriting a SID would
  -- orphan the resource it named -- Hone would keep paying for a number it no
  -- longer has any record of.
  if old.phone_number_sid is not null
     and new.phone_number_sid is distinct from old.phone_number_sid then
    raise exception
      'studio_sms_senders: phone_number_sid is write-once; overwriting it orphans a rented number'
      using errcode = 'check_violation';
  end if;

  if old.messaging_service_sid is not null
     and new.messaging_service_sid is distinct from old.messaging_service_sid then
    raise exception
      'studio_sms_senders: messaging_service_sid is write-once; overwriting it orphans a provider resource'
      using errcode = 'check_violation';
  end if;

  if old.phone_number is not null
     and new.phone_number is distinct from old.phone_number then
    raise exception
      'studio_sms_senders: phone_number is write-once for the life of a sender row; a replacement number is a new row after release'
      using errcode = 'check_violation';
  end if;

  if old.provisioned_at is not null
     and new.provisioned_at is distinct from old.provisioned_at then
    raise exception
      'studio_sms_senders: provisioned_at is recorded once'
      using errcode = 'check_violation';
  end if;

  if old.carrier_verified_at is not null
     and new.carrier_verified_at is distinct from old.carrier_verified_at then
    raise exception
      'studio_sms_senders: carrier_verified_at is recorded once'
      using errcode = 'check_violation';
  end if;

  -- Legal transitions. INVARIANT 3 lives here: `error` may retry or release,
  -- but it may NEVER return to `off`. "Reset and start over" is the gesture
  -- that abandons a possibly-purchased number and buys another one.
  if new.status is distinct from old.status then
    if not (
      (old.status = 'off'          and new.status in ('selecting', 'provisioning', 'error'))
      or (old.status = 'selecting'   and new.status in ('provisioning', 'off', 'error'))
      or (old.status = 'provisioning' and new.status in ('active', 'awaiting_verification', 'error', 'releasing'))
      or (old.status = 'awaiting_verification' and new.status in ('active', 'releasing'))
      or (old.status = 'active'      and new.status in ('suspended', 'releasing'))
      or (old.status = 'suspended'   and new.status in ('active', 'releasing'))
      or (old.status = 'error'       and new.status in ('provisioning', 'releasing'))
      or (old.status = 'releasing'   and new.status in ('released', 'error'))
    ) then
      raise exception
        'studio_sms_senders: illegal sender transition % -> %', old.status, new.status
        using errcode = 'check_violation';
    end if;
  end if;

  if old.status = 'released' then
    raise exception
      'studio_sms_senders: a released sender is history and is never rewritten'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Park a bought toll-free number until its verification is approved
-- ---------------------------------------------------------------------------
create or replace function public.park_studio_sms_toll_free_for_verification(
  p_studio_id             uuid,
  p_claim_key             text,
  p_lease_generation      integer,
  p_phone_number          text,
  p_phone_number_sid      text,
  p_messaging_service_sid text
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row public.studio_sms_senders%rowtype;
begin
  if p_studio_id is null
     or p_claim_key is null
     or p_lease_generation is null
     or p_phone_number is null
     or p_phone_number_sid is null
     or p_messaging_service_sid is null then
    return 'invalid_input';
  end if;

  if p_phone_number !~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$' then
    return 'not_toll_free';
  end if;

  select *
    into v_row
    from public.studio_sms_senders s
   where s.studio_id              = p_studio_id
     and s.provisioning_claim_key = p_claim_key
     and s.status <> 'released'
   for update;

  if v_row.id is null then
    return 'claim_not_found';
  end if;

  -- The same fence as 0191's finalize: a displaced worker never records its
  -- resources over the live attempt's.
  if v_row.provisioning_lease_generation <> p_lease_generation then
    return 'lease_lost';
  end if;

  if v_row.status in ('awaiting_verification', 'active') then
    if v_row.phone_number_sid = p_phone_number_sid
       and v_row.messaging_service_sid = p_messaging_service_sid
       and v_row.phone_number = p_phone_number then
      return case when v_row.status = 'active' then 'already_active' else 'already_awaiting' end;
    end if;
    return 'conflict';
  end if;

  if v_row.status <> 'provisioning' then
    return 'not_provisioning';
  end if;

  if v_row.phone_number_sid is not null
     and (v_row.phone_number_sid <> p_phone_number_sid
          or v_row.messaging_service_sid is distinct from p_messaging_service_sid
          or v_row.phone_number is distinct from p_phone_number) then
    return 'conflict';
  end if;

  begin
    update public.studio_sms_senders
       set phone_number          = coalesce(v_row.phone_number, p_phone_number),
           phone_number_sid      = coalesce(v_row.phone_number_sid, p_phone_number_sid),
           messaging_service_sid = coalesce(v_row.messaging_service_sid, p_messaging_service_sid),
           provisioned_at        = coalesce(v_row.provisioned_at, now()),
           status                = 'awaiting_verification',
           last_error_code       = null,
           last_error_at         = null
     where id = v_row.id;
  exception
    when unique_violation then
      return 'conflict';
    when check_violation then
      return 'conflict';
  end;

  return 'awaiting_verification';
end;
$$;

comment on function public.park_studio_sms_toll_free_for_verification(uuid, text, integer, text, text, text) is
  'HON-219 (0463): records the provider resources a toll-free provisioning attempt produced and moves the sender from provisioning to awaiting_verification, which holds no lease and needs no test text. Fenced by the lease generation like 0191 finalize. Returns awaiting_verification | already_awaiting | already_active | conflict | lease_lost | claim_not_found | not_provisioning | not_toll_free | invalid_input. service_role only.';

revoke execute on function public.park_studio_sms_toll_free_for_verification(uuid, text, integer, text, text, text) from public;
revoke execute on function public.park_studio_sms_toll_free_for_verification(uuid, text, integer, text, text, text) from anon;
revoke execute on function public.park_studio_sms_toll_free_for_verification(uuid, text, integer, text, text, text) from authenticated;
revoke execute on function public.park_studio_sms_toll_free_for_verification(uuid, text, integer, text, text, text) from service_role;
grant execute on function public.park_studio_sms_toll_free_for_verification(uuid, text, integer, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Activate a toll-free number the carrier approved
-- ---------------------------------------------------------------------------
create or replace function public.activate_verified_studio_sms_sender(
  p_studio_id          uuid,
  p_expected_sender_id uuid,
  p_expected_phone     text
)
returns text
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row public.studio_sms_senders%rowtype;
begin
  if p_studio_id is null or p_expected_sender_id is null
     or p_expected_phone is null
     or p_expected_phone !~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$' then
    return 'invalid_input';
  end if;

  select *
    into v_row
    from public.studio_sms_senders s
   where s.studio_id = p_studio_id
     and s.status <> 'released'
   for update;

  if v_row.id is null or v_row.id <> p_expected_sender_id
     or v_row.phone_number is distinct from p_expected_phone then
    return 'sender_changed';
  end if;

  if v_row.status = 'active' then
    return 'already_active';
  end if;
  if v_row.status <> 'awaiting_verification' then
    return 'sender_changed';
  end if;

  if not exists (
    select 1
      from public.studio_sms_sender_registrations r
     where r.studio_id    = p_studio_id
       and r.sender_id    = v_row.id
       and r.phone_number = v_row.phone_number
       and r.kind         = 'toll_free_verification'
       and r.status       = 'approved'
  ) then
    return 'not_approved';
  end if;

  update public.studio_sms_senders
     set status              = 'active',
         carrier_verified_at = now(),
         last_error_code     = null,
         last_error_at       = null
   where id = v_row.id;

  return 'activated';
end;
$$;

comment on function public.activate_verified_studio_sms_sender(uuid, uuid, text) is
  'HON-219 (0463): moves the studio''s awaiting_verification toll-free sender to active, stamping carrier_verified_at, only while it is still the sender and number expected and 0217 holds an approved toll_free_verification for that sender and number. Called by the verification sweep. Returns activated | already_active | not_approved | sender_changed | invalid_input. service_role only.';

revoke execute on function public.activate_verified_studio_sms_sender(uuid, uuid, text) from public;
revoke execute on function public.activate_verified_studio_sms_sender(uuid, uuid, text) from anon;
revoke execute on function public.activate_verified_studio_sms_sender(uuid, uuid, text) from authenticated;
revoke execute on function public.activate_verified_studio_sms_sender(uuid, uuid, text) from service_role;
grant execute on function public.activate_verified_studio_sms_sender(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. The daily sweep also reads senders waiting for verification
-- ---------------------------------------------------------------------------
create or replace function public.studio_sms_campaign_sweep_batch(
  p_limit integer
)
returns table (studio_id uuid)
language sql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
  with picked as (
    select s.studio_id
      from public.studio_sms_senders s
      left join public.studio_sms_campaign_sweep_attempts a on a.studio_id = s.studio_id
     where s.status in ('active', 'awaiting_verification')
     group by s.studio_id, a.attempted_at
     order by a.attempted_at asc nulls first, s.studio_id asc
     limit least(greatest(coalesce(p_limit, 0), 0), 500)
  )
  insert into public.studio_sms_campaign_sweep_attempts as t (studio_id, attempted_at)
  select p.studio_id, pg_catalog.clock_timestamp() from picked p
  on conflict (studio_id) do update set attempted_at = excluded.attempted_at
  returning t.studio_id;
$$;
comment on function public.studio_sms_campaign_sweep_batch(integer) is
  'HON-93 (0429), HON-219 (0463): hands out up to p_limit (capped at 500) studios with an active or awaiting_verification SMS sender, least recently attempted first (never attempted first, ties by studio id), stamping an attempt on each. Studio ids only; never touches a campaign binding. For the daily campaign-binding sweep; service_role only.';

revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from public;
revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from anon;
revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from authenticated;
revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from service_role;
grant execute on function public.studio_sms_campaign_sweep_batch(integer) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Self-check
-- ---------------------------------------------------------------------------
do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.park_studio_sms_toll_free_for_verification(uuid, text, integer, text, text, text)',
    'public.activate_verified_studio_sms_sender(uuid, uuid, text)',
    'public.studio_sms_campaign_sweep_batch(integer)'
  ] loop
    if has_function_privilege('anon', v_fn, 'execute') or has_function_privilege('authenticated', v_fn, 'execute')
       or not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception '0463 self-check: % is not service_role only', v_fn using errcode = 'check_violation';
    end if;
  end loop;
end $$;

commit;
