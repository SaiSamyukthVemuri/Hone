-- 0666: a studio that never took a card payment through Hone opens card payments itself. Its owner accepts the 0.5% platform fee and it is on, in one step.
-- ORDER: apply this BEFORE the application change ships
-- Without it an owner's press on the new page answers "nothing was changed" and saves nothing. The page before this change does not use it.
--
-- It uses the commands of 0597 and none of its rules is weaker: the owner only, one rate and one wording, never a draft wording, never an exempt studio,
-- only US/usd or CA/cad. A studio that already took a card payment gets 'not_new' and keeps its 30 days' notice. A fee an operator once stopped, or
-- prepared at another rate, stays with the operator ('operator'). A fee that ended because an exemption was recorded was not stopped: once the exemption
-- ends, the owner accepts again and it is on.
--
-- An operator's stop now has its own record, studio_platform_fee_stops, whatever its reason says and also when the fee was not on yet or never prepared.
-- set_studio_platform_fee is the one of 0597 with two more lines: each stop writes that record. Its answers and its own audit rows are as before.
-- Nothing is charged by applying it. HONE_PLATFORM_FEE stays the switch of the application.
-- Proved in tests/db/platform-fee-self-service-0666.db.test.ts.
begin;

set local lock_timeout = '5s';

create table if not exists public.studio_platform_fee_stops (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id) on delete cascade,
  actor text not null,
  reason text not null,
  stopped_at timestamptz not null default now()
);

create index if not exists studio_platform_fee_stops_studio_idx on public.studio_platform_fee_stops (studio_id, stopped_at desc);

comment on table public.studio_platform_fee_stops is
  '0666. Append-only: an operator stopped the platform fee of a studio, also when it was not on. With a row here only an operator can switch the fee on. Written only by set_studio_platform_fee; an exemption writes none.';

alter table public.studio_platform_fee_stops enable row level security;
revoke all on public.studio_platform_fee_stops from public, anon, authenticated, service_role;
grant select on public.studio_platform_fee_stops to service_role;

-- Stops from before this file. An exemption left the same audit row, so its own record tells them apart; a row without that record counts as a stop.
insert into public.studio_platform_fee_stops (studio_id, actor, reason, stopped_at)
select a.studio_id, a.actor, a.reason, a.changed_at
  from public.studio_platform_fee_audit a
 where a.old_enabled and not a.new_enabled
   and not exists (
     select 1 from public.studio_platform_fee_exemptions e
      where e.studio_id = a.studio_id and e.exempt and e.actor = a.actor and a.reason = 'exemption recorded: ' || e.reason
        and e.recorded_at >= a.changed_at and e.recorded_at < a.changed_at + interval '1 minute')
   and not exists (select 1 from public.studio_platform_fee_stops s where s.studio_id = a.studio_id and s.stopped_at = a.changed_at);

create or replace function public.set_studio_platform_fee(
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
    insert into public.studio_platform_fee_stops (studio_id, actor, reason) values (p_studio_id, v_actor, v_reason);
    return 'ok';
  end if;
  if not p_enabled and p_fee_bps is null then
    -- Nothing was on. The stop is kept all the same, so the owner cannot switch the fee on after it.
    insert into public.studio_platform_fee_stops (studio_id, actor, reason) values (p_studio_id, v_actor, v_reason);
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

revoke execute on function public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date) from public, anon, authenticated;
grant execute on function public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date) to service_role;

create function public.open_studio_platform_fee(p_studio_id uuid, p_practitioner_id uuid, p_fee_bps integer, p_wording_version text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor text := 'owner:' || p_practitioner_id;
  v_reason constant text := 'accepted by the owner before the first card payment';
  v_ref text := 'self-service ' || btrim(p_wording_version);
  r text;
begin
  if p_studio_id is null or p_practitioner_id is null or p_fee_bps is null or p_fee_bps < 1 or p_fee_bps > 50
     or length(btrim(coalesce(p_wording_version, ''))) not between 1 and 100 then
    return 'invalid_input';
  end if;
  -- The same lock as the operator's commands: one change of a studio's fee at a time, so two presses make one acceptance.
  perform 1 from public.studios where id = p_studio_id for no key update;
  if not found then
    return 'not_found';
  end if;
  if not exists (
    select 1 from public.practitioners p where p.id = p_practitioner_id and p.studio_id = p_studio_id and p.role = 'owner' and p.active
  ) then
    return 'not_owner';
  end if;
  if public.studio_took_card_payment(p_studio_id) then
    return 'not_new';
  end if;
  if exists (select 1 from public.studio_platform_fee_settings s where s.studio_id = p_studio_id and s.enabled) then
    return 'already_accepted';
  end if;
  if exists (select 1 from public.studio_platform_fee_stops s where s.studio_id = p_studio_id)
     or exists (select 1 from public.studio_platform_fee_settings s where s.studio_id = p_studio_id and s.fee_bps <> p_fee_bps) then
    return 'operator';
  end if;

  r := public.set_studio_platform_fee(p_studio_id, false, p_fee_bps, v_actor, v_reason, v_ref, p_wording_version);
  if r not in ('ok', 'unchanged') then
    return r;
  end if;
  r := public.accept_studio_platform_fee(p_studio_id, p_practitioner_id, p_fee_bps, p_wording_version);
  if r not in ('ok', 'already_accepted') then
    raise exception 'open_studio_platform_fee: acceptance answered %', r using errcode = 'check_violation';
  end if;
  r := public.set_studio_platform_fee(p_studio_id, true, p_fee_bps, v_actor, v_reason, v_ref, p_wording_version);
  if r <> 'ok' then
    raise exception 'open_studio_platform_fee: switching on answered %', r using errcode = 'check_violation';
  end if;
  return 'ok';
end;
$$;

comment on function public.open_studio_platform_fee(uuid, uuid, integer, text) is
  '0666. The owner of a studio without a card payment accepts the platform fee and it is on, in one transaction. Service role only.';

revoke execute on function public.open_studio_platform_fee(uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.open_studio_platform_fee(uuid, uuid, integer, text) to service_role;

commit;
