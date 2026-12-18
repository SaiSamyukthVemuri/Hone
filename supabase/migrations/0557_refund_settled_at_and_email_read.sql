-- 0557 (HON-311). The client refund confirmation email reads the refund it announces, and measures its age from settlement.
--
-- WHY: the email runs on the service-role client, and 0393 grants payment_refunds and visit_external_payments to authenticated
-- (owner RLS) only, so every direct read failed. And a card refund never gets confirmed_at (0393 sets it for external refunds
-- only), so its age fell back to the request time, and a card refund that took over 14 days to settle never sent.
--
-- WHAT IT DOES:
--   - payment_refunds.settled_at: stamped now() the first time a row becomes 'succeeded' (insert or update), and kept on
--     every other write (cleared only if a mirrored legacy row leaves 'succeeded'). Its own BEFORE trigger is named to fire
--     after payment_refunds_guard_trg (same-timing triggers fire in name order), so it stamps the move the guard accepted.
--     A write that supplies or changes it is refused, whoever makes it; neither authenticated nor service_role holds
--     UPDATE on the table in any case. The 0393 guard is not changed.
--   - No backfill: rows from before this apply keep settled_at null, and the email treats null as too old to send. By design.
--   - read_payment_refund_for_email(studio, refund): read-only, SECURITY DEFINER. At most one row, only when the refund AND its
--     payment belong to that studio. Ids, money, status, settled_at and the external payment's method, amount and
--     currency; never the reason or any other free text. read_payment_refund_ids_for_email(studio, Stripe refund ids): the ids of that studio's refunds among them.
--     EXECUTE on both is revoked from public, anon, authenticated and service_role by name, then granted to service_role.
-- Nothing is activated: the email stays off (HONE_CLIENT_REFUND_EMAIL_ENABLED). Prepared and HELD for Sam; not applied hosted.
-- ORDER: apply BEFORE the application change ships (the email calls read_payment_refund_for_email).
-- Rollback: supabase/rollbacks/0557_refund_settled_at_and_email_read.down.sql.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.payment_refunds') is null or to_regclass('public.visit_external_payments') is null
     or to_regclass('public.payment_charge_attempts') is null then
    raise exception '0557: a table this migration builds on is missing' using errcode = 'check_violation';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payment_refunds' and column_name = 'settled_at')
     or to_regprocedure('public.read_payment_refund_for_email(uuid,uuid)') is not null
     or to_regprocedure('public.read_payment_refund_ids_for_email(uuid,text[])') is not null
     or to_regprocedure('public.payment_refunds_settled_at()') is not null then
    raise exception '0557: already applied' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.payment_refunds add column settled_at timestamptz;
alter table public.payment_refunds add constraint payment_refunds_settled_at_check check (settled_at is null or status = 'succeeded');

create function public.payment_refunds_settled_at() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if new.settled_at is not null then
      raise exception 'payment_refunds: settled_at is stamped when the refund settles, never written' using errcode = '23514';
    end if;
    if new.status = 'succeeded' then new.settled_at := now(); end if;
    return new;
  end if;
  if new.settled_at is distinct from old.settled_at then
    raise exception 'payment_refunds: settled_at is stamped when the refund settles, never written' using errcode = '23514';
  end if;
  if new.status = 'succeeded' and old.status is distinct from 'succeeded' then
    new.settled_at := now();
  elsif new.status <> 'succeeded' then
    new.settled_at := null;
  end if;
  return new;
end;
$$;
create trigger payment_refunds_settled_at_trg before insert or update on public.payment_refunds
  for each row execute function public.payment_refunds_settled_at();
revoke all privileges on function public.payment_refunds_settled_at() from public, anon, authenticated, service_role;

create function public.read_payment_refund_for_email(p_studio_id uuid, p_refund_id uuid)
returns table (
  id uuid,
  studio_id uuid,
  appointment_id uuid,
  attempt_id uuid,
  external_payment_id uuid,
  amount_cents integer,
  currency text,
  status text,
  settled_at timestamptz,
  external_method text,
  external_appointment_id uuid,
  external_amount_cents integer,
  external_currency text
)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select r.id, r.studio_id, r.appointment_id, r.attempt_id, r.external_payment_id, r.amount_cents, r.currency, r.status, r.settled_at,
         e.method, e.appointment_id, e.amount_cents, e.currency
    from public.payment_refunds r
    left join public.visit_external_payments e on e.id = r.external_payment_id and e.studio_id = r.studio_id
    left join public.payment_charge_attempts a on a.id = r.attempt_id and a.studio_id = r.studio_id
   where p_studio_id is not null and p_refund_id is not null
     and r.id = p_refund_id and r.studio_id = p_studio_id
     and (e.id is not null or a.id is not null)
   limit 1;
$$;
revoke all privileges on function public.read_payment_refund_for_email(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_payment_refund_for_email(uuid, uuid) to service_role;

-- The Stripe refund webhook names refunds by their Stripe ids: this returns the ids of this studio's refunds among them (at most 100).
create function public.read_payment_refund_ids_for_email(p_studio_id uuid, p_stripe_refund_ids text[])
returns table (id uuid)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select r.id
    from public.payment_refunds r
   where p_studio_id is not null and cardinality(p_stripe_refund_ids) between 1 and 100
     and r.studio_id = p_studio_id and r.stripe_refund_id = any (p_stripe_refund_ids)
   order by r.id;
$$;
revoke all privileges on function public.read_payment_refund_ids_for_email(uuid, text[]) from public, anon, authenticated, service_role;
grant execute on function public.read_payment_refund_ids_for_email(uuid, text[]) to service_role;

do $$
begin
  if has_function_privilege('anon', 'public.read_payment_refund_for_email(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.read_payment_refund_for_email(uuid,uuid)', 'execute')
     or not has_function_privilege('service_role', 'public.read_payment_refund_for_email(uuid,uuid)', 'execute')
     or has_function_privilege('anon', 'public.read_payment_refund_ids_for_email(uuid,text[])', 'execute')
     or has_function_privilege('authenticated', 'public.read_payment_refund_ids_for_email(uuid,text[])', 'execute')
     or not has_function_privilege('service_role', 'public.read_payment_refund_ids_for_email(uuid,text[])', 'execute') then
    raise exception '0557: the refund email reads must be service_role only' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
