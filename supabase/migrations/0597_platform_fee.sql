-- 0597: Hone's platform fee on card treatment payments (HON-90), Canada and the US. NOT APPLIED. Its apply needs its own approval. Nothing is charged by
-- applying it: no studio is prepared or enabled.
-- ORDER: apply this BEFORE the application change ships
-- (Without it that application sends no fee, refuses a live US treatment payment and takes a Canadian one exactly as before. The application's own switch,
-- HONE_PLATFORM_FEE, is a separate step after it and is off.)
--
-- The studio pays a percentage (basis points, at most 50 = 0.50%) of each saved-card treatment payment (charge_reason session_payment), in the currency of
-- the payment. Recovered from the unmerged 0392 of 27 November 2026. Off for every studio until an operator prepares it, the owner accepts it and an operator
-- enables it. A draft wording can be neither prepared nor accepted. An operator can record that a studio is exempt: it then takes card payments and is neither
-- shown nor charged the fee. A studio that already took a card payment through Hone must have been told 30 days before. It can be on only while the studio's recorded country and currency agree (US/usd or CA/cad). Nothing here names a Stripe platform or a company.
--
--   studio_platform_fee_acceptances   append-only: which owner accepted which rate and wording, and when
--   studio_platform_fee_settings      one row for each studio; no row = not prepared; enabled = false = prepared or stopped: both OFF
--   studio_platform_fee_audit         append-only: every change of the setting
--   studio_platform_fee_exemptions    append-only: every exemption an operator recorded or ended, with reason, person and time. The newest row counts. An
--                                     exempt studio has no settings row, so nothing can be prepared, accepted, enabled or claimed for it
--   payment_charge_attempts           platform_fee_bps / platform_fee_cents: stored by the command that claims the payment, so before the Stripe request
--                                     and once for each payment. platform_fee_returns: every
--                                     application fee refund Stripe made (its id, amount and time), so a repeated or late event counts once;
--                                     platform_fee_refunded_cents: their sum. stripe_application_fee_id / platform_fee_checked_at: Stripe's fee object,
--                                     once compared. platform_fee_exemption_id: the exemption the payment was claimed under. platform_fee_tried_at: the last daily check, so that one that never settles waits its turn
--
-- ROUNDING, held by a CHECK: fee = floor((amount_cents * fee_bps + 5000) / 10000), half up. At 50 bps: 22500 -> 113, 10000 -> 50, 100 -> 1, 99 -> 0. A fee
-- of 0 is never stored or sent.
-- Proved in tests/db/platform-fee-0597.db.test.ts.

begin;

set local lock_timeout = '5s';

create table public.studio_platform_fee_acceptances (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id) on delete cascade,
  fee_bps smallint not null,
  wording_version text not null,
  accepted_by_practitioner_id uuid not null,
  accepted_at timestamptz not null default clock_timestamp(),
  constraint studio_platform_fee_acceptances_bps_check check (fee_bps between 1 and 50),
  constraint studio_platform_fee_acceptances_wording_check check (length(btrim(wording_version)) between 1 and 100),
  constraint studio_platform_fee_acceptances_owner_fk foreign key (accepted_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id)
);

create index studio_platform_fee_acceptances_terms_idx on public.studio_platform_fee_acceptances (studio_id, fee_bps, wording_version, accepted_at desc);

comment on table public.studio_platform_fee_acceptances is
  '0597. Append-only record of the studio owner accepting Hone''s platform fee: rate, wording version, who and when. Written only by accept_studio_platform_fee.';

alter table public.studio_platform_fee_acceptances enable row level security;
revoke all on public.studio_platform_fee_acceptances from public, anon, authenticated, service_role;
grant select on public.studio_platform_fee_acceptances to service_role;

create table public.studio_platform_fee_settings (
  studio_id uuid primary key references public.studios(id) on delete cascade,
  enabled boolean not null default false,
  fee_bps smallint not null,
  wording_version text not null,
  owner_told_on date,
  terms_set_at timestamptz not null default now(),
  fee_started_at timestamptz,
  verification_reference text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint studio_platform_fee_settings_bps_check check (fee_bps between 1 and 50),
  constraint studio_platform_fee_settings_wording_check check (length(btrim(wording_version)) between 1 and 100 and wording_version !~* '^\s*draft'),
  constraint studio_platform_fee_settings_reference_check check (length(btrim(verification_reference)) between 1 and 1000)
);

comment on table public.studio_platform_fee_settings is
  '0597. Platform fee of a studio. An absent row (not prepared) or enabled = false (prepared, or stopped) means NO fee. fee_bps is capped at 50 (0.50%) by the database. wording_version: the text the owner is asked to accept, never a draft. owner_told_on: the day the owner was told of this rate and wording. terms_set_at: since when rate and wording are these; only an acceptance after it counts. fee_started_at: the first live payment that was claimed with them. Written by set_studio_platform_fee; fee_started_at by the claim.';

alter table public.studio_platform_fee_settings enable row level security;

revoke all on public.studio_platform_fee_settings from public;
revoke all on public.studio_platform_fee_settings from anon;
revoke all on public.studio_platform_fee_settings from authenticated;
revoke all on public.studio_platform_fee_settings from service_role;
grant select on public.studio_platform_fee_settings to service_role;

create table public.studio_platform_fee_audit (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id) on delete cascade,
  old_enabled boolean,
  new_enabled boolean not null,
  old_fee_bps smallint,
  new_fee_bps smallint not null,
  wording_version text not null,
  owner_told_on date,
  actor text not null,
  reason text not null,
  verification_reference text,
  changed_at timestamptz not null default now()
);

create index studio_platform_fee_audit_studio_idx
  on public.studio_platform_fee_audit (studio_id, changed_at desc);

comment on table public.studio_platform_fee_audit is
  '0597. Append-only trail of every platform-fee setting change: who (actor text), why (reason), and the old and new values. The command is its only writer; no role holds INSERT, UPDATE or DELETE.';

alter table public.studio_platform_fee_audit enable row level security;

revoke all on public.studio_platform_fee_audit from public;
revoke all on public.studio_platform_fee_audit from anon;
revoke all on public.studio_platform_fee_audit from authenticated;
revoke all on public.studio_platform_fee_audit from service_role;
grant select on public.studio_platform_fee_audit to service_role;

create table public.studio_platform_fee_exemptions (
  id uuid primary key default gen_random_uuid(),
  position bigint generated always as identity,
  studio_id uuid not null references public.studios(id) on delete cascade,
  exempt boolean not null,
  reason text not null,
  actor text not null,
  recorded_at timestamptz not null default clock_timestamp(),
  constraint studio_platform_fee_exemptions_reason_check check (length(btrim(reason)) between 1 and 1000),
  constraint studio_platform_fee_exemptions_actor_check check (length(btrim(actor)) between 1 and 200)
);

create index studio_platform_fee_exemptions_studio_idx on public.studio_platform_fee_exemptions (studio_id, position desc);

comment on table public.studio_platform_fee_exemptions is
  '0597. Append-only: an operator recorded (exempt = true) or ended (exempt = false) the exemption of a studio from Hone''s platform fee, with reason, person and time. The newest row of a studio counts; no row = not exempt. Written only by set_studio_platform_fee_exemption.';

alter table public.studio_platform_fee_exemptions enable row level security;
revoke all on public.studio_platform_fee_exemptions from public, anon, authenticated, service_role;
grant select on public.studio_platform_fee_exemptions to service_role;

-- The exemption in force for a studio, or null.
create function public.platform_fee_exemption(p_studio_id uuid)
returns uuid
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select case when e.exempt then e.id end from public.studio_platform_fee_exemptions e where e.studio_id = p_studio_id order by e.position desc limit 1;
$$;

revoke execute on function public.platform_fee_exemption(uuid) from public, anon, authenticated, service_role;

-- Whether a studio ever took a real card payment through Hone, for any reason; a refunded one counts. Tests do not. Uses the index of 0394.
create function public.studio_took_card_payment(p_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (select 1 from public.payment_charge_attempts a where a.studio_id = p_studio_id and a.stripe_livemode = true and a.status = 'succeeded');
$$;

revoke execute on function public.studio_took_card_payment(uuid) from public, anon, authenticated, service_role;
grant execute on function public.studio_took_card_payment(uuid) to service_role;

-- Such a studio is told at least 30 days before its fee starts: 30 whole days, whatever the hour of the email. A studio that never took one only accepts.
create function public.platform_fee_notice_missing(p_studio_id uuid, p_owner_told_on date)
returns boolean
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select (p_owner_told_on is null or p_owner_told_on + 30 >= (now() at time zone 'utc')::date)
     and public.studio_took_card_payment(p_studio_id);
$$;

revoke execute on function public.platform_fee_notice_missing(uuid, date) from public, anon, authenticated, service_role;

-- Whether the owner accepted this rate and wording since they were set. An older acceptance of the same words does not count after a change in between.
create function public.platform_fee_accepted(p_studio_id uuid, p_fee_bps integer, p_wording_version text, p_since timestamptz)
returns boolean
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select exists (select 1 from public.studio_platform_fee_acceptances a
    where a.studio_id = p_studio_id and a.fee_bps = p_fee_bps and a.wording_version = p_wording_version and a.accepted_at >= p_since);
$$;

revoke execute on function public.platform_fee_accepted(uuid, integer, text, timestamptz) from public, anon, authenticated, service_role;

-- A changed rate or wording is a new fee: it needs a new acceptance and a new notice, and it has not started.
-- An exempt studio has no setting at all.
-- An enabled setting requires a recorded country and currency that agree, the owner's acceptance of this rate and wording, and the notice, whoever writes it.
create function public.studio_platform_fee_settings_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if public.platform_fee_exemption(new.studio_id) is not null then
    raise exception 'studio_platform_fee_settings: this studio is exempt from the platform fee'
      using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and (new.fee_bps <> old.fee_bps or new.wording_version <> old.wording_version) then
    new.terms_set_at := clock_timestamp();
    new.fee_started_at := null;
  end if;
  if new.enabled and not exists (
    select 1 from public.studio_payment_jurisdictions j
     where j.studio_id = new.studio_id and (j.payment_country, j.payment_currency) in (('US', 'usd'), ('CA', 'cad'))
  ) then
    raise exception 'studio_platform_fee_settings: a platform fee can be enabled only for a studio whose payment country and currency agree (US/usd or CA/cad)'
      using errcode = 'check_violation';
  end if;
  if new.enabled and not public.platform_fee_accepted(new.studio_id, new.fee_bps, new.wording_version, new.terms_set_at) then
    raise exception 'studio_platform_fee_settings: the studio owner has not accepted this platform fee'
      using errcode = 'check_violation';
  end if;
  if new.enabled and public.platform_fee_notice_missing(new.studio_id, new.owner_told_on) then
    raise exception 'studio_platform_fee_settings: the studio owner was not told 30 days before'
      using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.studio_platform_fee_settings_guard() from public;
revoke execute on function public.studio_platform_fee_settings_guard() from anon;
revoke execute on function public.studio_platform_fee_settings_guard() from authenticated;
revoke execute on function public.studio_platform_fee_settings_guard() from service_role;

create trigger studio_platform_fee_settings_guard
  before insert or update of studio_id, enabled, fee_bps, wording_version, owner_told_on, terms_set_at on public.studio_platform_fee_settings
  for each row execute function public.studio_platform_fee_settings_guard();

-- The other direction: the payment country and currency of a studio cannot change while its fee is on.
create function public.studio_payment_jurisdictions_platform_fee_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if (new.payment_country is distinct from old.payment_country or new.payment_currency is distinct from old.payment_currency)
     and exists (select 1 from public.studio_platform_fee_settings s where s.studio_id = new.studio_id and s.enabled) then
    raise exception 'studio_payment_jurisdictions: this studio has an enabled platform fee; turn the fee off before changing its payment country or currency'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke execute on function public.studio_payment_jurisdictions_platform_fee_guard() from public;
revoke execute on function public.studio_payment_jurisdictions_platform_fee_guard() from anon;
revoke execute on function public.studio_payment_jurisdictions_platform_fee_guard() from authenticated;
revoke execute on function public.studio_payment_jurisdictions_platform_fee_guard() from service_role;

create trigger studio_payment_jurisdictions_platform_fee_guard
  before update of payment_country, payment_currency on public.studio_payment_jurisdictions
  for each row execute function public.studio_payment_jurisdictions_platform_fee_guard();

-- The ONE writer, in three steps: prepare (false, with a rate and the wording: the owner is then shown the fee), enable (true) and stop (false).
-- Preparing again records the day the owner was told (p_owner_told_on); a value that is not given stays as it is. Another rate or wording starts again: the old
-- day is dropped, and only an acceptance after the change counts.
--   ok / unchanged        applied (an audit row is written) / already in that state (nothing written)
--   invalid_input         no studio or setting, no actor or reason, a prepare or enable without a fee in 1..50 or without a verification reference, a first
--                         prepare without a wording version, or a notice day in the future
--   not_found             no such studio
--   refused_exempt        an exemption is in force: nothing can be prepared or enabled until it is ended
--   refused_region        the studio's recorded payment country and currency are missing or do not agree
--   refused_not_prepared  enabling a fee that was never prepared for this studio
--   refused_draft_wording the wording version is a draft
--   refused_not_accepted  enabling a rate or wording the studio owner has not accepted since it was prepared
--   refused_notice        enabling a studio that already took a card payment through Hone before 30 whole days have passed since its owner was told
create function public.set_studio_platform_fee(
  p_studio_id uuid,
  p_enabled boolean,
  p_fee_bps integer,
  p_actor text,
  p_reason text,
  p_verification_reference text default null,
  p_wording_version text default null,
  p_owner_told_on date default null
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor text := btrim(coalesce(p_actor, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_ref text := btrim(coalesce(p_verification_reference, ''));
  v_old public.studio_platform_fee_settings%rowtype;
  v_have boolean;
  v_bps smallint;
  v_wording text := nullif(btrim(coalesce(p_wording_version, '')), '');
  v_told date;
  v_same boolean;
begin
  if p_studio_id is null or p_enabled is null
     or v_actor = '' or length(v_actor) > 200 or v_reason = '' or length(v_reason) > 1000 or length(v_ref) > 1000
     or length(v_wording) > 100 or p_owner_told_on > (now() at time zone 'utc')::date then
    return 'invalid_input';
  end if;
  if p_enabled and (p_fee_bps is null or p_fee_bps < 1 or p_fee_bps > 50 or v_ref = '') then
    return 'invalid_input';
  end if;
  -- One change of a studio's fee or exemption at a time.
  perform 1 from public.studios where id = p_studio_id for no key update;
  if not found then
    return 'not_found';
  end if;
  if (p_enabled or p_fee_bps is not null) and public.platform_fee_exemption(p_studio_id) is not null then
    return 'refused_exempt';
  end if;

  -- Serialise with a concurrent jurisdiction change for this studio.
  perform 1 from public.studio_payment_jurisdictions where studio_id = p_studio_id for share;
  select * into v_old from public.studio_platform_fee_settings where studio_id = p_studio_id for update;
  v_have := found;

  if not p_enabled and v_have and v_old.enabled then
    update public.studio_platform_fee_settings set enabled = false where studio_id = p_studio_id;
    insert into public.studio_platform_fee_audit
      (studio_id, old_enabled, new_enabled, old_fee_bps, new_fee_bps, wording_version, owner_told_on, actor, reason, verification_reference)
    values (p_studio_id, true, false, v_old.fee_bps, v_old.fee_bps, v_old.wording_version, v_old.owner_told_on, v_actor, v_reason, nullif(v_ref, ''));
    return 'ok';
  end if;
  if not p_enabled and p_fee_bps is null then
    return 'unchanged';
  end if;

  -- From here: prepare (enabled = false, with a rate) or enable.
  if p_fee_bps < 1 or p_fee_bps > 50 or v_ref = '' then
    return 'invalid_input';
  end if;
  if not exists (
    select 1 from public.studio_payment_jurisdictions j
     where j.studio_id = p_studio_id and (j.payment_country, j.payment_currency) in (('US', 'usd'), ('CA', 'cad'))
  ) then
    return 'refused_region';
  end if;
  v_bps := p_fee_bps::smallint;
  if p_enabled and not v_have then
    return 'refused_not_prepared';
  end if;
  if v_have then
    v_wording := coalesce(v_wording, v_old.wording_version);
  end if;
  v_same := v_have and v_old.fee_bps = v_bps and v_old.wording_version = v_wording;
  v_told := case when v_same then coalesce(p_owner_told_on, v_old.owner_told_on) else p_owner_told_on end;
  if v_wording is null then
    return 'invalid_input';
  end if;
  if v_wording ~* '^\s*draft' then
    return 'refused_draft_wording';
  end if;
  if v_same and v_old.enabled = p_enabled and v_old.owner_told_on is not distinct from v_told then
    return 'unchanged';
  end if;
  if p_enabled and not (v_same and public.platform_fee_accepted(p_studio_id, v_bps, v_wording, v_old.terms_set_at)) then
    return 'refused_not_accepted';
  end if;
  if p_enabled and public.platform_fee_notice_missing(p_studio_id, v_told) then
    return 'refused_notice';
  end if;
  insert into public.studio_platform_fee_settings (studio_id, enabled, fee_bps, wording_version, owner_told_on, verification_reference, terms_set_at)
  values (p_studio_id, p_enabled, v_bps, v_wording, v_told, v_ref, case when v_same then v_old.terms_set_at else clock_timestamp() end)
  on conflict (studio_id) do update
    set enabled = excluded.enabled, fee_bps = excluded.fee_bps, wording_version = excluded.wording_version, owner_told_on = excluded.owner_told_on,
        verification_reference = excluded.verification_reference;
  insert into public.studio_platform_fee_audit
    (studio_id, old_enabled, new_enabled, old_fee_bps, new_fee_bps, wording_version, owner_told_on, actor, reason, verification_reference)
  values (p_studio_id, case when v_have then v_old.enabled end, p_enabled, case when v_have then v_old.fee_bps end, v_bps, v_wording, v_told, v_actor, v_reason, v_ref);
  return 'ok';
end;
$$;

revoke execute on function public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date) from public;
revoke execute on function public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date) from anon;
revoke execute on function public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date) from authenticated;
revoke execute on function public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date) from service_role;
grant execute on function public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date) to service_role;

-- Records or ends an exemption. Recording one removes the studio's fee setting in the same transaction (its history stays in the audit), so ending it later
-- starts nothing: the fee has to be prepared, announced and accepted again.
--   ok / unchanged   a row is written / the studio already is, or is not, exempt: nothing written
--   invalid_input    no studio or answer, no person or reason
--   not_found        no such studio
create function public.set_studio_platform_fee_exemption(p_studio_id uuid, p_exempt boolean, p_actor text, p_reason text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor text := btrim(coalesce(p_actor, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_old public.studio_platform_fee_settings%rowtype;
begin
  if p_studio_id is null or p_exempt is null or v_actor = '' or length(v_actor) > 200 or v_reason = '' or length(v_reason) > 1000 then
    return 'invalid_input';
  end if;
  perform 1 from public.studios where id = p_studio_id for no key update;
  if not found then
    return 'not_found';
  end if;
  if p_exempt = (public.platform_fee_exemption(p_studio_id) is not null) then
    return 'unchanged';
  end if;
  if p_exempt then
    delete from public.studio_platform_fee_settings where studio_id = p_studio_id returning * into v_old;
    if found then
      insert into public.studio_platform_fee_audit
        (studio_id, old_enabled, new_enabled, old_fee_bps, new_fee_bps, wording_version, owner_told_on, actor, reason)
      values (p_studio_id, v_old.enabled, false, v_old.fee_bps, v_old.fee_bps, v_old.wording_version, v_old.owner_told_on, v_actor, 'exemption recorded: ' || v_reason);
    end if;
  end if;
  insert into public.studio_platform_fee_exemptions (studio_id, exempt, reason, actor) values (p_studio_id, p_exempt, v_reason, v_actor);
  return 'ok';
end;
$$;

revoke execute on function public.set_studio_platform_fee_exemption(uuid, boolean, text, text) from public, anon, authenticated, service_role;
grant execute on function public.set_studio_platform_fee_exemption(uuid, boolean, text, text) to service_role;

-- The owner's acceptance. It enables nothing.
--   ok / already_accepted   recorded / the same rate and wording were accepted before (the first record stays)
--   invalid_input, not_owner
--   not_prepared            no fee, or another rate or wording, was prepared for this studio (a draft is never prepared, an exempt studio neither)
create function public.accept_studio_platform_fee(p_studio_id uuid, p_practitioner_id uuid, p_fee_bps integer, p_wording_version text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_since timestamptz;
begin
  if p_studio_id is null or p_practitioner_id is null or p_fee_bps is null or p_fee_bps < 1 or p_fee_bps > 50
     or length(btrim(coalesce(p_wording_version, ''))) not between 1 and 100 then
    return 'invalid_input';
  end if;
  if not exists (
    select 1 from public.practitioners p where p.id = p_practitioner_id and p.studio_id = p_studio_id and p.role = 'owner' and p.active
  ) then
    return 'not_owner';
  end if;
  select s.terms_set_at into v_since
    from public.studio_platform_fee_settings s where s.studio_id = p_studio_id and s.fee_bps = p_fee_bps and s.wording_version = btrim(p_wording_version) for update;
  if not found then
    return 'not_prepared';
  end if;
  if public.platform_fee_accepted(p_studio_id, p_fee_bps, btrim(p_wording_version), v_since) then
    return 'already_accepted';
  end if;
  insert into public.studio_platform_fee_acceptances (studio_id, fee_bps, wording_version, accepted_by_practitioner_id)
  values (p_studio_id, p_fee_bps::smallint, btrim(p_wording_version), p_practitioner_id);
  return 'ok';
end;
$$;

revoke execute on function public.accept_studio_platform_fee(uuid, uuid, integer, text) from public, anon, authenticated, service_role;
grant execute on function public.accept_studio_platform_fee(uuid, uuid, integer, text) to service_role;

-- The fee frozen on the attempt.
alter table public.payment_charge_attempts
  add column platform_fee_bps smallint,
  add column platform_fee_cents integer,
  add column platform_fee_refunded_cents integer,
  add column platform_fee_returns jsonb,
  add column stripe_application_fee_id text,
  add column platform_fee_checked_at timestamptz,
  add column platform_fee_tried_at timestamptz,
  add column platform_fee_disputes_asked_at timestamptz,
  add column platform_fee_exemption_id uuid;

alter table public.payment_charge_attempts
  add constraint payment_charge_attempts_platform_fee_check check (
    (platform_fee_bps is null and platform_fee_cents is null and platform_fee_refunded_cents is null
      and platform_fee_returns is null and stripe_application_fee_id is null and platform_fee_checked_at is null and platform_fee_tried_at is null
      and platform_fee_disputes_asked_at is null)
    or (
      currency in ('usd', 'cad') and charge_reason = 'session_payment' and platform_fee_exemption_id is null
      and platform_fee_bps is not null and platform_fee_bps between 1 and 50
      and platform_fee_cents is not null and platform_fee_cents >= 1
      -- the rounding rule: amount x bps / 10000, half up. No writer can store another number.
      and platform_fee_cents = ((amount_cents::bigint * platform_fee_bps + 5000) / 10000)
      and (platform_fee_refunded_cents is null or platform_fee_refunded_cents between 0 and platform_fee_cents)
      and (platform_fee_returns is null or jsonb_typeof(platform_fee_returns) = 'array')
    )
  );

comment on column public.payment_charge_attempts.platform_fee_bps is
  '0597. The platform fee rate (basis points, 1..50) frozen on this attempt before the Stripe request. NULL = no fee.';
comment on column public.payment_charge_attempts.platform_fee_cents is
  '0597. The application_fee_amount sent for this attempt: floor((amount_cents * platform_fee_bps + 5000) / 10000). NULL = no fee.';
comment on column public.payment_charge_attempts.platform_fee_refunded_cents is
  '0597. How much of the platform fee the studio has back: the sum of platform_fee_returns. Known only while platform_fee_checked_at is set; read it as unknown otherwise, never as zero.';
comment on column public.payment_charge_attempts.platform_fee_returns is
  '0597. Append-only list of the application fee refunds Stripe made for this payment: {id, amount, created}, with {dispute} when it was returned for a lost dispute. A negative amount with {failed_refund} is a part Stripe took back when a refund failed later; its id is the studio''s balance entry, or operator:<refund> when an operator noted it (0 = nothing was taken back); one for each failed refund. {returned_for} is what a person then returned by hand at Stripe for that refund. Written only by record_platform_fee_state.';
comment on column public.payment_charge_attempts.stripe_application_fee_id is
  '0597. Stripe''s application fee object for this payment, recorded once its amount was compared with platform_fee_cents.';
comment on column public.payment_charge_attempts.platform_fee_checked_at is
  '0597. When Stripe''s application fee was last found equal to platform_fee_cents. NULL on a fee-bearing payment = not compared yet.';

comment on column public.payment_charge_attempts.platform_fee_tried_at is
  '0597. When the daily check last looked at this payment, whatever came of it. It only decides whose turn is next.';

comment on column public.payment_charge_attempts.platform_fee_disputes_asked_at is
  '0597. When the daily check last asked Stripe for the disputes of this payment''s account, kept on one payment of the account. It only decides whose turn is next.';

comment on column public.payment_charge_attempts.platform_fee_exemption_id is
  '0597. The exemption (studio_platform_fee_exemptions) under which this payment was claimed without a fee. NULL = none was needed or in force.';

create function public.payment_charge_attempts_platform_fee_immutable()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if old.platform_fee_bps is not null or old.platform_fee_cents is not null then
    if new.platform_fee_bps is distinct from old.platform_fee_bps or new.platform_fee_cents is distinct from old.platform_fee_cents then
      raise exception 'payment_charge_attempts: the platform fee is fixed once set and never changes'
        using errcode = 'check_violation';
    end if;
  end if;
  if old.platform_fee_exemption_id is not null and new.platform_fee_exemption_id is distinct from old.platform_fee_exemption_id then
    raise exception 'payment_charge_attempts: the exemption a payment was claimed under never changes'
      using errcode = 'check_violation';
  end if;
  if old.platform_fee_returns is not null and (new.platform_fee_returns is null or not new.platform_fee_returns @> old.platform_fee_returns) then
    raise exception 'payment_charge_attempts: a recorded platform fee return is never changed or removed'
      using errcode = 'check_violation';
  end if;
  if new.platform_fee_refunded_cents is distinct from
     (case when new.platform_fee_returns is not null then (select coalesce(sum(r.amount), 0) from jsonb_to_recordset(new.platform_fee_returns) as r(amount integer)) end) then
    raise exception 'payment_charge_attempts: platform_fee_refunded_cents is always the sum of platform_fee_returns'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

revoke execute on function public.payment_charge_attempts_platform_fee_immutable() from public;
revoke execute on function public.payment_charge_attempts_platform_fee_immutable() from anon;
revoke execute on function public.payment_charge_attempts_platform_fee_immutable() from authenticated;
revoke execute on function public.payment_charge_attempts_platform_fee_immutable() from service_role;

create trigger payment_charge_attempts_platform_fee_immutable
  before update of platform_fee_bps, platform_fee_cents, platform_fee_refunded_cents, platform_fee_returns, platform_fee_exemption_id on public.payment_charge_attempts
  for each row execute function public.payment_charge_attempts_platform_fee_immutable();

-- The claim of a treatment payment while the platform fee is in use: the existing claim (0477), unchanged, and the fee, in one transaction. Whoever wins the
-- claim stores the fee; everybody else is told the stored one. So two presses can never send one Stripe key with two fees, and an answer that is lost
-- after the commit is found again by the next press. Answers as the claim does, as one object, with platform_fee_cents (null = send none).
--   platform_fee_not_enabled   a live payment without an enabled fee, in the US or of a Canadian studio that never took a card payment: not claimed,
--                              nothing stored. A Canadian studio that already takes card payments goes on without a fee, as before
-- An exempt studio is never refused here and never pays: the payment stores the exemption it was claimed under. The setting is held while the payment is
-- claimed, so an exemption that is recorded meanwhile waits, or is seen. A payment claimed before it keeps its stored fee.
-- p_fee_in_use: the application's switch. False stores no fee; a live US payment then goes through only for an exempt studio.
-- The 30 days are checked again until the first live treatment payment is claimed under the fee: a Canadian studio can be enabled as new and then take treatment
-- payments without a fee while the application's switch is off. It goes on without a fee until its owner was told 30 days before. A cancellation or no-show
-- charge in between never carries this fee and holds nothing up.
create function public.claim_session_payment_with_platform_fee(p_attempt_id uuid, p_practitioner_id uuid, p_idempotency_key text, p_fee_in_use boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a record;
  c record;
  v_bps smallint;
  v_told date;
  v_started timestamptz;
  v_exemption uuid;
  v_fee integer;
begin
  select pca.studio_id, pca.status, pca.charge_reason, pca.currency, pca.amount_cents, pca.stripe_livemode into a
    from public.payment_charge_attempts pca where pca.id = p_attempt_id;
  if a.charge_reason = 'session_payment' then
    select s.fee_bps, s.owner_told_on, s.fee_started_at into v_bps, v_told, v_started
      from public.studio_platform_fee_settings s
      join public.studio_payment_jurisdictions j on j.studio_id = s.studio_id
     where s.studio_id = a.studio_id and s.enabled and coalesce(p_fee_in_use, false)
       and (j.payment_country, j.payment_currency) in (('US', 'usd'), ('CA', 'cad')) and j.payment_currency = a.currency
       for key share of s;
    if v_bps is not null and a.stripe_livemode and v_started is null and public.platform_fee_notice_missing(a.studio_id, v_told)
       and exists (select 1 from public.payment_charge_attempts p where p.studio_id = a.studio_id and p.stripe_livemode = true and p.status = 'succeeded' and p.charge_reason = 'session_payment') then
      v_bps := null;
    end if;
    if v_bps is null then
      v_exemption := public.platform_fee_exemption(a.studio_id);
    end if;
    if v_bps is null and v_exemption is null and a.status = 'ready' and a.stripe_livemode and (a.currency = 'usd' or not public.studio_took_card_payment(a.studio_id)) then
      return jsonb_build_object('result', 'platform_fee_not_enabled');
    end if;
  end if;

  select * into c from public.claim_session_payment_charge_attempt(p_attempt_id, p_practitioner_id, p_idempotency_key);
  if c.result = 'claimed' and v_bps is not null then
    v_fee := (c.amount_cents::bigint * v_bps + 5000) / 10000;
    if v_fee >= 1 then
      update public.payment_charge_attempts set platform_fee_bps = v_bps, platform_fee_cents = v_fee
       where id = p_attempt_id and platform_fee_cents is null;
    end if;
    if a.stripe_livemode and v_started is null then
      update public.studio_platform_fee_settings set fee_started_at = now() where studio_id = a.studio_id and enabled and fee_started_at is null;
    end if;
  end if;
  if c.result = 'claimed' and v_exemption is not null then
    update public.payment_charge_attempts set platform_fee_exemption_id = v_exemption where id = p_attempt_id and platform_fee_cents is null;
  end if;
  return to_jsonb(c) || coalesce(
    (select jsonb_build_object('platform_fee_cents', pca.platform_fee_cents, 'platform_fee_exemption_id', pca.platform_fee_exemption_id)
       from public.payment_charge_attempts pca where pca.id = p_attempt_id and c.result in ('claimed', 'already_pending')),
    jsonb_build_object('platform_fee_cents', null, 'platform_fee_exemption_id', null));
end;
$$;

revoke execute on function public.claim_session_payment_with_platform_fee(uuid, uuid, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.claim_session_payment_with_platform_fee(uuid, uuid, text, boolean) to service_role;

-- The Stripe refunds that Hone itself made for one fee-bearing payment, so that a refund from the studio's own Dashboard can be told apart. Only ids:
-- service_role has no read on payment_refunds.
create function public.platform_fee_hone_refund_ids(p_attempt_id uuid)
returns text[]
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(array_agg(r.stripe_refund_id order by r.stripe_refund_id), '{}'::text[])
    from public.payment_refunds r
    join public.payment_charge_attempts a on a.id = r.attempt_id and a.studio_id = r.studio_id
   where a.id = p_attempt_id and a.platform_fee_cents is not null
     and r.source = 'hone' and not r.legacy and r.stripe_refund_id is not null;
$$;

revoke execute on function public.platform_fee_hone_refund_ids(uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_fee_hone_refund_ids(uuid) to service_role;

-- The connected accounts that have a payment with the fee, the longest unasked first. The daily check asks Stripe for their disputes, so a lost one is found also
-- when its event never came. payment_id: the account's first such payment, on which the check notes when it asked.
create function public.platform_fee_accounts(p_livemode boolean)
returns table (studio_id uuid, stripe_account_id text, payment_id uuid)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select a.studio_id, a.stripe_account_id, (array_agg(a.id order by a.charged_at, a.id))[1] from public.payment_charge_attempts a
   where a.platform_fee_cents is not null and a.status = 'succeeded' and a.stripe_livemode = p_livemode and a.stripe_account_id is not null
   group by a.studio_id, a.stripe_account_id
   order by max(a.platform_fee_disputes_asked_at) nulls first, a.stripe_account_id;
$$;

revoke execute on function public.platform_fee_accounts(boolean) from public, anon, authenticated, service_role;
grant execute on function public.platform_fee_accounts(boolean) to service_role;

-- What Hone took from one studio and returned, for the operator. Live payments only, each currency apart. What was returned counts only payments that were
-- compared with Stripe; the others are told apart (unchecked_*), never as zero.
create function public.platform_fee_totals(p_studio_id uuid)
returns table (currency text, payments bigint, fee_cents bigint, returned_cents bigint, returned_for_disputes_cents bigint, unchecked_payments bigint, unchecked_fee_cents bigint)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select a.currency, count(*), sum(a.platform_fee_cents), coalesce(sum(a.platform_fee_refunded_cents) filter (where a.platform_fee_checked_at is not null), 0),
         coalesce(sum((select sum(r.amount) from jsonb_to_recordset(coalesce(a.platform_fee_returns, '[]'::jsonb)) as r(amount integer, dispute text) where r.dispute is not null))
           filter (where a.platform_fee_checked_at is not null), 0)::bigint,
         count(*) filter (where a.platform_fee_checked_at is null), coalesce(sum(a.platform_fee_cents) filter (where a.platform_fee_checked_at is null), 0)
    from public.payment_charge_attempts a
   where a.studio_id = p_studio_id and a.platform_fee_cents is not null and a.status = 'succeeded' and a.stripe_livemode
   group by a.currency order by a.currency;
$$;

revoke execute on function public.platform_fee_totals(uuid) from public, anon, authenticated, service_role;
grant execute on function public.platform_fee_totals(uuid) to service_role;

-- The payments of which Stripe took a part back that nobody returned by hand yet, the longest untried first. No Stripe event tells Hone of such a return, so the
-- daily check and the owner's own check ask for it again, as long as disputes are asked for.
create function public.platform_fee_taken_back_open(p_livemode boolean, p_studio_id uuid, p_limit integer)
returns setof uuid
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select a.id from public.payment_charge_attempts a
   where a.platform_fee_cents is not null and a.platform_fee_checked_at is not null and a.status = 'succeeded' and a.stripe_livemode = p_livemode
     and (p_studio_id is null or a.studio_id = p_studio_id) and a.charged_at > now() - interval '540 days'
     and (select sum(r.amount) from jsonb_to_recordset(a.platform_fee_returns) as r(amount integer, failed_refund text, returned_for text)
           where r.failed_refund is not null or r.returned_for is not null) < 0
   order by a.platform_fee_tried_at nulls first, a.charged_at, a.id
   limit least(p_limit, 100);
$$;

revoke execute on function public.platform_fee_taken_back_open(boolean, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.platform_fee_taken_back_open(boolean, uuid, integer) to service_role;

-- What Stripe holds for one payment: its fee object and every fee refund, [{id, amount, created}], with {dispute} for a lost dispute. A part Stripe
-- took back when a refund failed later is an entry of its own: a negative amount with {failed_refund}, or 0 when an operator found nothing was taken.
-- Each failed refund has one such entry: the first one stays, and another with the same amount is the same fact. What a person returned by hand afterwards
-- is an entry with {returned_for}, never more than was taken back for that refund. Repeating it changes nothing.
--   ok                 recorded
--   not_found, no_fee  no such payment, or it carries no fee
--   fee_differs        Stripe's fee, or its id, is not the recorded one: nothing written
--   returns_conflict   an unreadable fee refund, one already recorded otherwise, or more returned than the fee and what was taken back: nothing written
create function public.record_platform_fee_state(p_attempt_id uuid, p_application_fee_id text, p_fee_cents integer, p_returns jsonb)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a public.payment_charge_attempts%rowtype;
  v_all jsonb;
  v_sum bigint;
  v_gross bigint;
  v_rows integer;
  v_ids integer;
  v_failed integer;
  v_failed_refunds integer;
begin
  select * into a from public.payment_charge_attempts where id = p_attempt_id for update;
  if not found then return 'not_found'; end if;
  if a.platform_fee_cents is null then return 'no_fee'; end if;
  if p_fee_cents is distinct from a.platform_fee_cents or coalesce(p_application_fee_id, '') = ''
     or (a.stripe_application_fee_id is not null and a.stripe_application_fee_id <> p_application_fee_id) then
    return 'fee_differs';
  end if;
  if jsonb_typeof(coalesce(p_returns, '[]'::jsonb)) <> 'array' then return 'returns_conflict'; end if;
  if exists (
    select 1 from jsonb_to_recordset(coalesce(p_returns, '[]'::jsonb)) as x(id text, amount integer, created bigint, dispute text, failed_refund text, returned_for text)
     where coalesce(x.id, '') = '' or x.amount is null or x.created is null or num_nonnulls(x.dispute, x.failed_refund, x.returned_for) > 1
        or (x.failed_refund is null and x.amount <= 0) or (x.failed_refund is not null and x.amount > 0)
  ) then
    return 'returns_conflict';
  end if;
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', y.id, 'amount', y.amount, 'created', y.created, 'dispute', y.dispute, 'failed_refund', y.failed_refund, 'returned_for', y.returned_for)) order by y.created, y.id), '[]'::jsonb),
         coalesce(sum(y.amount), 0), coalesce(sum(y.amount) filter (where y.amount > 0 and y.returned_for is null), 0), count(*), count(distinct y.id),
         count(y.failed_refund), count(distinct y.failed_refund)
    into v_all, v_sum, v_gross, v_rows, v_ids, v_failed, v_failed_refunds
    from (
      select r.id, r.amount, r.created, r.dispute, r.failed_refund, r.returned_for
        from jsonb_to_recordset(coalesce(a.platform_fee_returns, '[]'::jsonb)) as r(id text, amount integer, created bigint, dispute text, failed_refund text, returned_for text)
      union
      select x.id, x.amount, x.created, x.dispute, x.failed_refund, x.returned_for
        from jsonb_to_recordset(coalesce(p_returns, '[]'::jsonb)) as x(id text, amount integer, created bigint, dispute text, failed_refund text, returned_for text)
       where not exists (select 1 from jsonb_to_recordset(coalesce(a.platform_fee_returns, '[]'::jsonb)) as r(amount integer, failed_refund text)
                          where r.failed_refund = x.failed_refund and r.amount = x.amount)
    ) y;
  if exists (
    select 1 from jsonb_to_recordset(v_all) as h(amount integer, failed_refund text, returned_for text)
     where coalesce(h.returned_for, h.failed_refund) is not null
     group by coalesce(h.returned_for, h.failed_refund) having sum(h.amount) > 0
  ) then
    return 'returns_conflict';
  end if;
  if v_rows <> v_ids or v_failed <> v_failed_refunds or v_gross > a.platform_fee_cents or v_sum < 0 then return 'returns_conflict'; end if;
  update public.payment_charge_attempts
     set stripe_application_fee_id = p_application_fee_id, platform_fee_checked_at = now(),
         platform_fee_returns = v_all, platform_fee_refunded_cents = v_sum::integer
   where id = a.id;
  return 'ok';
end;
$$;

revoke execute on function public.record_platform_fee_state(uuid, text, integer, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.record_platform_fee_state(uuid, text, integer, jsonb) to service_role;

commit;
