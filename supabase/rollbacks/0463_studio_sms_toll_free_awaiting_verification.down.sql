-- 0463 DOWN: restore 0191's status check and transition guard and 0429's sweep batch, byte for byte, and drop the two 0463 writers.
-- IDEMPOTENT.
--
-- REFUSES while any sender is awaiting_verification (0191's status check has no such value), or is active or suspended on its carrier approval
-- alone (0191's readiness check needs a test text). Release those senders first.
--
-- AFTER THIS ROLLBACK a bought toll-free number can no longer wait for its verification outside the lease, and the daily sweep reads
-- only active senders again.
begin;
set local lock_timeout = '5s';

-- Keep the preflight and constraint changes atomic with respect to sender updates.
lock table public.studio_sms_senders in share row exclusive mode;

do $down$
begin
  if exists (select 1 from public.studio_sms_senders where status = 'awaiting_verification') then
    raise exception '0463 down refused: a sender is awaiting_verification; release it first' using errcode = '55000';
  end if;
  if exists (select 1 from public.studio_sms_senders where status = 'active' and last_test_ok_at is null) then
    raise exception '0463 down refused: a sender is active on its carrier approval alone; release it first' using errcode = '55000';
  end if;
  -- A suspended sender may resume without a new activation. On a repeat
  -- rollback the approval column is already gone, so read the optional key.
  if exists (
    select 1 from public.studio_sms_senders s
    where s.status = 'suspended' and s.last_test_ok_at is null
      and (to_jsonb(s) ->> 'carrier_verified_at') is not null
  ) then
    raise exception '0463 down refused: a suspended sender depends on carrier approval; release it first' using errcode = '55000';
  end if;
end;
$down$;

drop function if exists public.park_studio_sms_toll_free_for_verification(uuid, text, integer, text, text, text);
drop function if exists public.activate_verified_studio_sms_sender(uuid, uuid, text);

alter table public.studio_sms_senders
  drop constraint if exists studio_sms_senders_awaiting_verification_check;
alter table public.studio_sms_senders
  drop constraint if exists studio_sms_senders_carrier_verified_toll_free_check;
alter table public.studio_sms_senders
  drop constraint if exists studio_sms_senders_active_readiness_check;
alter table public.studio_sms_senders
  add constraint studio_sms_senders_active_readiness_check
  check (
    status <> 'active'
    or (
      phone_number          is not null
      and phone_number_sid  is not null
      and messaging_service_sid is not null
      and provisioned_at    is not null
      and last_test_ok_at   is not null
    )
  );
alter table public.studio_sms_senders
  drop constraint if exists studio_sms_senders_status_check;
alter table public.studio_sms_senders
  add constraint studio_sms_senders_status_check
  check (status in (
    'off', 'selecting', 'provisioning', 'active',
    'suspended', 'error', 'releasing', 'released'
  ));

-- 0191's transition guard.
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

  -- Legal transitions. INVARIANT 3 lives here: `error` may retry or release,
  -- but it may NEVER return to `off`. "Reset and start over" is the gesture
  -- that abandons a possibly-purchased number and buys another one.
  if new.status is distinct from old.status then
    if not (
      (old.status = 'off'          and new.status in ('selecting', 'provisioning', 'error'))
      or (old.status = 'selecting'   and new.status in ('provisioning', 'off', 'error'))
      or (old.status = 'provisioning' and new.status in ('active', 'error', 'releasing'))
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

-- 0429's sweep batch.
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
     where s.status = 'active'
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
  'HON-93 (0429): hands out up to p_limit (capped at 500) studios with an active SMS sender, least recently attempted first (never attempted first, ties by studio id), stamping an attempt on each. Studio ids only; never touches a campaign binding. For the daily campaign-binding sweep; service_role only.';

revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from public;
revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from anon;
revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from authenticated;
revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from service_role;
grant execute on function public.studio_sms_campaign_sweep_batch(integer) to service_role;

alter table public.studio_sms_senders
  drop column if exists carrier_verified_at;

commit;
