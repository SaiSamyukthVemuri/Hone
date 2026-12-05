-- 0413 (HON-84): EXACTLY ONE internal signup email per new studio.
--
-- One row per studio is the durable "signup alert" record. Both producers claim THIS row, so a studio is announced once
-- whichever path reaches it first:
--   * the invited owner (Admin -> New studio): the owner's acceptance or sign-in reconciliation activates their owner
--     membership, the app then drains claim_owner_signup_alerts for that signed-in owner;
--   * the paid signup (#1878): its provisioning inserts the owner active in the same transaction as the studio, the webhook then
--     drains claim_studio_signup_alert for that studio (replays find the row already sent).
--
-- What makes a row OWED (status 'pending'): a practitioners row that is role 'owner', active, and bound to an account
-- (user_id), for a studio that has no row yet. The trigger below writes it, whichever command activated the owner. An
-- invitation alone owes nothing (no practitioners row exists until acceptance). Receptionists and practitioners owe nothing.
-- A later owner, a deactivate/reactivate or a role change never owes a second one: the row is keyed on the studio.
--
-- Studios that already have an active owner when this applies are BACKFILLED as 'preexisting' (never sent): they are not new.
-- practitioners is locked first so no owner can activate between the backfill and the trigger.
--
-- The email itself carries no record id (#828 G-24); the idempotency key the sender gives the provider is delivery_key, a
-- random value that is never a studio or user id. Browser roles and service_role have no table access: the service-role
-- commands below are the only way in.
begin;
set local lock_timeout = '5s';

create table if not exists public.studio_signup_alerts (
  studio_id         uuid primary key references public.studios(id) on delete cascade,
  status            text not null default 'pending'
                    check (status in ('pending', 'sending', 'sent', 'unconfirmed', 'failed', 'preexisting')),
  delivery_key      uuid not null default gen_random_uuid(),
  attempt_id        uuid,
  attempts          integer not null default 0 check (attempts >= 0),
  activated_at      timestamptz not null default now(),
  last_attempted_at timestamptz,
  sent_at           timestamptz
);

alter table public.studio_signup_alerts enable row level security;
revoke all on table public.studio_signup_alerts from public, anon, authenticated, service_role;

-- No owner can activate between the backfill and the trigger.
lock table public.practitioners in share row exclusive mode;

insert into public.studio_signup_alerts (studio_id, status)
select distinct p.studio_id, 'preexisting'
from public.practitioners p
where p.role = 'owner' and p.active and p.user_id is not null
on conflict (studio_id) do nothing;

-- ---------------------------------------------------------------------------
-- The owed row. Never fails the activation: one insert that cannot conflict.
-- ---------------------------------------------------------------------------
create or replace function public.note_studio_owner_activation()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.role = 'owner' and new.active and new.user_id is not null then
    insert into public.studio_signup_alerts (studio_id)
    values (new.studio_id)
    on conflict (studio_id) do nothing;
  end if;
  return null;
end;
$$;

drop trigger if exists practitioners_note_studio_owner_activation on public.practitioners;
create trigger practitioners_note_studio_owner_activation
  after insert or update of role, active, user_id on public.practitioners
  for each row execute function public.note_studio_owner_activation();

-- ---------------------------------------------------------------------------
-- Activation path: claim every owed alert of the studios this account is an active owner of. A row is claimable while
-- pending, or while 'sending' for longer than 15 minutes (a crashed attempt; re-sent under the SAME delivery_key, so the
-- provider answers a repeat with its original result). Concurrent claims serialize on the row: one wins.
-- ---------------------------------------------------------------------------
create or replace function public.claim_owner_signup_alerts(p_user_id uuid)
returns table (studio_id uuid, attempt_id uuid, delivery_key uuid)
language sql security definer
set search_path = pg_catalog, pg_temp
as $$
  update public.studio_signup_alerts a
     set status = 'sending',
         attempt_id = gen_random_uuid(),
         last_attempted_at = now(),
         attempts = a.attempts + 1
   where (a.status = 'pending'
          or (a.status = 'sending' and a.last_attempted_at < now() - interval '15 minutes'))
     and exists (
       select 1 from public.practitioners p
        where p.studio_id = a.studio_id
          and p.user_id = p_user_id
          and p.role = 'owner'
          and p.active)
  returning a.studio_id, a.attempt_id, a.delivery_key;
$$;

-- ---------------------------------------------------------------------------
-- Paid path: claim this studio's alert. Same claimability as above; a studio with no active owner is never claimed. A
-- missing row (an owner activated while this trigger did not exist) is created and claimed in one statement.
-- ---------------------------------------------------------------------------
create or replace function public.claim_studio_signup_alert(p_studio_id uuid)
returns table (studio_id uuid, attempt_id uuid, delivery_key uuid)
language sql security definer
set search_path = pg_catalog, pg_temp
as $$
  insert into public.studio_signup_alerts as a (studio_id, status, attempt_id, last_attempted_at, attempts)
  select p_studio_id, 'sending', gen_random_uuid(), now(), 1
   where exists (
     select 1 from public.practitioners p
      where p.studio_id = p_studio_id
        and p.role = 'owner'
        and p.active
        and p.user_id is not null)
  on conflict on constraint studio_signup_alerts_pkey do update
     set status = 'sending',
         attempt_id = gen_random_uuid(),
         last_attempted_at = now(),
         attempts = a.attempts + 1
   where a.status = 'pending'
      or (a.status = 'sending' and a.last_attempted_at < now() - interval '15 minutes')
  returning a.studio_id, a.attempt_id, a.delivery_key;
$$;

-- ---------------------------------------------------------------------------
-- The outcome, compare-and-set on the claim's attempt: a superseded attempt can never overwrite a newer one.
--   sent         accepted by the provider (sent_at stamped)
--   unconfirmed  may have been accepted; final, never re-sent, so never twice
--   failed       refused in a way the same request would meet again; final
--   pending      refused in a way that may pass; owed again
-- ---------------------------------------------------------------------------
create or replace function public.record_studio_signup_alert_result(p_studio_id uuid, p_attempt_id uuid, p_status text)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare v_updated boolean;
begin
  if p_status is null or p_status not in ('sent', 'unconfirmed', 'failed', 'pending') then
    raise exception 'invalid signup alert result: %', p_status using errcode = '22023';
  end if;
  update public.studio_signup_alerts
     set status = p_status,
         sent_at = case when p_status = 'sent' then now() else sent_at end
   where studio_id = p_studio_id
     and attempt_id = p_attempt_id
     and status = 'sending'
  returning true into v_updated;
  return coalesce(v_updated, false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Authorization. Supabase's default privileges grant EXECUTE to anon, authenticated and service_role at create time, so
-- every function revokes from all of them by name. The three commands are service-role only (the trusted server adapters);
-- the trigger function is callable by nobody.
-- ---------------------------------------------------------------------------
revoke execute on function public.note_studio_owner_activation() from public;
revoke execute on function public.note_studio_owner_activation() from anon;
revoke execute on function public.note_studio_owner_activation() from authenticated;
revoke execute on function public.note_studio_owner_activation() from service_role;

revoke execute on function public.claim_owner_signup_alerts(uuid) from public;
revoke execute on function public.claim_owner_signup_alerts(uuid) from anon;
revoke execute on function public.claim_owner_signup_alerts(uuid) from authenticated;
revoke execute on function public.claim_owner_signup_alerts(uuid) from service_role;
grant execute on function public.claim_owner_signup_alerts(uuid) to service_role;

revoke execute on function public.claim_studio_signup_alert(uuid) from public;
revoke execute on function public.claim_studio_signup_alert(uuid) from anon;
revoke execute on function public.claim_studio_signup_alert(uuid) from authenticated;
revoke execute on function public.claim_studio_signup_alert(uuid) from service_role;
grant execute on function public.claim_studio_signup_alert(uuid) to service_role;

revoke execute on function public.record_studio_signup_alert_result(uuid, uuid, text) from public;
revoke execute on function public.record_studio_signup_alert_result(uuid, uuid, text) from anon;
revoke execute on function public.record_studio_signup_alert_result(uuid, uuid, text) from authenticated;
revoke execute on function public.record_studio_signup_alert_result(uuid, uuid, text) from service_role;
grant execute on function public.record_studio_signup_alert_result(uuid, uuid, text) to service_role;

commit;
