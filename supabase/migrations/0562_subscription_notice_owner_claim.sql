-- 0562 (HON-70, Sam 18 Dec): once live billing is explicitly enabled, each subscription notice reaches its own studio's
-- verified billing contact. hone_due_subscription_notices (0430) already names that contact as the recipient: the studio's
-- active owner, with a confirmed email.
--
-- WHAT IT DOES: adds claim_hone_subscription_notice_for_owner(), the 0387 claim without the single-recipient filter. Same
-- view, lease, 5-minute retry and 23-hour reconciliation rule; authorize_hone_subscription_notice still rechecks the recipient
-- before each send. Only the app calls it, and only with a live key at Hone's production address
-- (subscriptionNoticesToOwners); every other environment keeps claim_hone_subscription_notice with its one test inbox.
-- EXECUTE is revoked from public, anon and authenticated by name, then granted to service_role. No table, view or policy
-- changes. Nothing is activated: no live key is configured. Prepared and HELD for Sam; not applied hosted.
-- ORDER: apply BEFORE the application change ships with a live key (the worker calls this function in owner mode).
-- Rollback: supabase/rollbacks/0562_subscription_notice_owner_claim.down.sql.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.hone_due_subscription_notices') is null or to_regclass('public.hone_subscription_notices') is null
     or to_regprocedure('public.claim_hone_subscription_notice(text)') is null then
    raise exception '0562: an object this migration builds on is missing (apply 0387 and 0430 first)' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.claim_hone_subscription_notice_for_owner()') is not null then
    raise exception '0562: already applied' using errcode = 'check_violation';
  end if;
end;
$$;

create function public.claim_hone_subscription_notice_for_owner() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  notice public.hone_due_subscription_notices;
  token uuid := gen_random_uuid();
begin
  select d.* into notice from public.hone_due_subscription_notices d
    join public.hone_subscription_notices n on n.id=d.id
    where n.retry_at<=now() and (n.first_send_at is null or n.first_send_at > now()-interval '23 hours')
    order by n.retry_at,n.id limit 1 for update of n skip locked;
  if not found then
    if exists (
      select 1 from public.hone_due_subscription_notices d join public.hone_subscription_notices n on n.id=d.id
      where n.first_send_at<=now()-interval '23 hours'
    ) then return jsonb_build_object('needs_review',true); end if;
    return null;
  end if;
  update public.hone_subscription_notices set lease=token,retry_at=now()+interval '5 minutes' where id=notice.id;
  return to_jsonb(notice) || jsonb_build_object('lease',token);
end $$;

revoke all privileges on function public.claim_hone_subscription_notice_for_owner() from public, anon, authenticated;
grant execute on function public.claim_hone_subscription_notice_for_owner() to service_role;

do $$
begin
  if has_function_privilege('anon', 'public.claim_hone_subscription_notice_for_owner()', 'execute')
     or has_function_privilege('authenticated', 'public.claim_hone_subscription_notice_for_owner()', 'execute')
     or not has_function_privilege('service_role', 'public.claim_hone_subscription_notice_for_owner()', 'execute') then
    raise exception '0562: claim_hone_subscription_notice_for_owner must be service_role only' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
