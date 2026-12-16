-- ORDER: apply this BEFORE the application change ships
-- 0501 (unified receipts, Sam, 16 Dec 2026): one receipt per payment, whatever the method, with a short number that is
-- unique within the studio and never changes, and a send claim so a receipt email goes out at most once at a time.
--
--   payment_receipts            one row per receipted payment: (studio, source, payment) is unique, and so is
--                               (studio, receipt_number). source names the payment's table: a card charge
--                               (payment_charge_attempts), a studio-recorded split payment (visit_external_payments) or a
--                               legacy single-outcome settlement (appointment_settlements, waivers included).
--   payment_receipt_counters    the studio's last issued number. Issuing locks this row, so numbers are issued one at a
--                               time per studio, in order, with no gaps and no duplicates.
--
--   issue_payment_receipt(studio, source, payment)          owner only. Returns the payment's number, issuing it on the
--                                                           first call. Idempotent: a repeat returns the same number.
--   claim_payment_receipt_send(studio, source, payment)     owner only. Takes the send claim (none or failed -> sending).
--   settle_payment_receipt_send(studio, source, payment, outcome, failure_code)
--                                                           owner only. sending -> sent, failed, or released (none).
--
-- HISTORY. Nothing here reads or writes a payment row. A number, once issued, is never edited or deleted (the guard
-- refuses it); a studio's erasure cascades. The card's own 0076 receipt columns are untouched and keep serving the card
-- email; this table is what non-card receipts send through.
--
-- WHO. Every command resolves the actor with session_actor_practitioner and refuses anyone but an owner of the studio.
-- EXECUTE is revoked from public, anon and service_role and granted to authenticated only. The tables are readable by
-- the studio's owners and service_role; nobody writes them directly.
begin;
set local lock_timeout = '5s';

create table public.payment_receipt_counters (
  studio_id    uuid primary key references public.studios (id) on delete cascade,
  last_number  integer not null check (last_number >= 0)
);

create table public.payment_receipts (
  id                 uuid primary key default gen_random_uuid(),
  studio_id          uuid not null references public.studios (id) on delete cascade,
  source             text not null check (source in ('charge_attempt', 'visit_external_payment', 'settlement')),
  payment_id         uuid not null,
  receipt_number     integer not null check (receipt_number >= 1),
  issued_at          timestamptz not null default now(),
  send_status        text check (send_status in ('sending', 'sent', 'failed')),
  send_claimed_at    timestamptz,
  sent_at            timestamptz,
  send_failure_code  text check (send_failure_code is null or send_failure_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  constraint payment_receipts_one_per_payment unique (studio_id, source, payment_id),
  constraint payment_receipts_number_unique unique (studio_id, receipt_number),
  constraint payment_receipts_send_evidence_check check (
    (send_status is null and send_claimed_at is null and sent_at is null and send_failure_code is null)
    or (send_status = 'sending' and send_claimed_at is not null and sent_at is null and send_failure_code is null)
    or (send_status = 'sent' and send_claimed_at is not null and sent_at is not null and send_failure_code is null)
    or (send_status = 'failed' and send_claimed_at is not null and sent_at is null and send_failure_code is not null)
  )
);

create function public.payment_receipts_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.studios s where s.id = old.studio_id) then return old; end if;
    raise exception 'payment_receipts: a receipt is never deleted' using errcode = '23514';
  end if;
  if (new.id, new.studio_id, new.source, new.payment_id, new.receipt_number, new.issued_at)
     is distinct from (old.id, old.studio_id, old.source, old.payment_id, old.receipt_number, old.issued_at) then
    raise exception 'payment_receipts: a receipt number never changes' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger payment_receipts_guard_trg before update or delete on public.payment_receipts
  for each row execute function public.payment_receipts_guard();

alter table public.payment_receipt_counters enable row level security;
alter table public.payment_receipts enable row level security;
create policy "payment_receipts_owner_select" on public.payment_receipts for select to authenticated
  using (public.is_studio_owner(payment_receipts.studio_id));
revoke all on public.payment_receipt_counters from public, anon, authenticated, service_role;
revoke all on public.payment_receipts from public, anon, authenticated, service_role;
grant select on public.payment_receipts to authenticated, service_role;

-- A payment can be receipted only while it is a current, collected (or waived) payment of this studio.
create function public.payment_receipt_eligible(p_studio_id uuid, p_source text, p_payment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case p_source
    when 'charge_attempt' then exists (
      select 1 from public.payment_charge_attempts a
      where a.id = p_payment_id and a.studio_id = p_studio_id and a.status = 'succeeded'
        and nullif(a.stripe_payment_intent_id, '') is not null and a.charged_at is not null)
    when 'visit_external_payment' then exists (
      select 1 from public.visit_external_payments e
      where e.id = p_payment_id and e.studio_id = p_studio_id and e.state = 'confirmed' and e.voided_at is null)
    when 'settlement' then exists (
      select 1 from public.appointment_settlements t
      where t.id = p_payment_id and t.studio_id = p_studio_id and t.superseded_at is null
        and t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external', 'waived'))
    else false
  end;
$$;

create function public.issue_payment_receipt(p_studio_id uuid, p_source text, p_payment_id uuid)
returns table (result text, receipt_number integer, issued_at timestamptz)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  v_number integer;
  v_issued timestamptz;
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    raise exception 'payment receipts: owner only' using errcode = '42501';
  end if;
  if p_source is null or p_source not in ('charge_attempt', 'visit_external_payment', 'settlement') or p_payment_id is null then
    raise exception 'payment receipts: unknown payment' using errcode = '22023';
  end if;

  select r.receipt_number, r.issued_at into v_number, v_issued from public.payment_receipts r
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id;
  if found then return query select 'existing'::text, v_number, v_issued; return; end if;

  if not public.payment_receipt_eligible(p_studio_id, p_source, p_payment_id) then
    return query select 'not_eligible'::text, null::integer, null::timestamptz; return;
  end if;

  insert into public.payment_receipt_counters (studio_id, last_number) values (p_studio_id, 0) on conflict do nothing;
  perform 1 from public.payment_receipt_counters c where c.studio_id = p_studio_id for update;
  -- A concurrent first call may have issued the number while this one waited for the lock.
  select r.receipt_number, r.issued_at into v_number, v_issued from public.payment_receipts r
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id;
  if found then return query select 'existing'::text, v_number, v_issued; return; end if;

  update public.payment_receipt_counters c set last_number = c.last_number + 1
  where c.studio_id = p_studio_id returning c.last_number into v_number;
  insert into public.payment_receipts (studio_id, source, payment_id, receipt_number)
  values (p_studio_id, p_source, p_payment_id, v_number)
  returning payment_receipts.issued_at into v_issued;
  return query select 'issued'::text, v_number, v_issued;
end;
$$;

create function public.claim_payment_receipt_send(p_studio_id uuid, p_source text, p_payment_id uuid)
returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_status text;
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    raise exception 'payment receipts: owner only' using errcode = '42501';
  end if;
  select r.send_status into v_status from public.payment_receipts r
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id for update;
  if not found then return 'not_issued'; end if;
  if v_status = 'sent' then return 'already_sent'; end if;
  if v_status = 'sending' then return 'in_flight'; end if;
  update public.payment_receipts r
  set send_status = 'sending', send_claimed_at = now(), sent_at = null, send_failure_code = null
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id;
  return 'claimed';
end;
$$;

create function public.settle_payment_receipt_send(
  p_studio_id uuid, p_source text, p_payment_id uuid, p_outcome text, p_failure_code text
) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    raise exception 'payment receipts: owner only' using errcode = '42501';
  end if;
  if p_outcome is null or p_outcome not in ('sent', 'failed', 'released')
     or (p_outcome = 'failed') <> (p_failure_code is not null) then
    raise exception 'payment receipts: unknown send outcome' using errcode = '22023';
  end if;
  update public.payment_receipts r
  set send_status = case p_outcome when 'released' then null else p_outcome end,
      send_claimed_at = case p_outcome when 'released' then null else r.send_claimed_at end,
      sent_at = case p_outcome when 'sent' then now() else null end,
      send_failure_code = case p_outcome when 'failed' then p_failure_code else null end
  where r.studio_id = p_studio_id and r.source = p_source and r.payment_id = p_payment_id and r.send_status = 'sending';
  return case when found then 'settled' else 'not_sending' end;
end;
$$;

revoke all privileges on function public.payment_receipts_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_receipt_eligible(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.issue_payment_receipt(uuid, text, uuid) from public, anon, service_role;
revoke all privileges on function public.claim_payment_receipt_send(uuid, text, uuid) from public, anon, service_role;
revoke all privileges on function public.settle_payment_receipt_send(uuid, text, uuid, text, text) from public, anon, service_role;
grant execute on function public.issue_payment_receipt(uuid, text, uuid) to authenticated;
grant execute on function public.claim_payment_receipt_send(uuid, text, uuid) to authenticated;
grant execute on function public.settle_payment_receipt_send(uuid, text, uuid, text, text) to authenticated;

commit;
