-- ORDER: apply this BEFORE the application change ships
-- HON-203: 0387's claim_hone_subscription_notice(p_recipient) returns only notices addressed to one test inbox, so in
-- production no owner would ever receive a renewal warning, pause email or receipt. This adds the production claim: the
-- same claim with no recipient filter, so each due notice is claimed for its own studio owner (the view's recipient is
-- the verified email of that studio's active owner). The worker chooses it only on the canonical production origin with
-- no test inbox set. 0387's claim, authorize and finish are unchanged: the lease, the payload hash and sent_at still let a
-- notice reach the mail provider at most once, and a retry reuses the original message and idempotency key.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.hone_due_subscription_notices') is null
     or to_regprocedure('public.authorize_hone_subscription_notice(uuid,uuid,text,text,timestamptz)') is null
     or to_regprocedure('public.finish_hone_subscription_notice(uuid,uuid)') is null then
    raise exception '0445 needs the 0387 subscription notice queue';
  end if;
end $$;

create function public.claim_hone_owner_subscription_notice() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  notice public.hone_due_subscription_notices;
  token uuid := gen_random_uuid();
begin
  select d.* into notice from public.hone_due_subscription_notices d
    join public.hone_subscription_notices n on n.id=d.id
    where n.retry_at<=now()
      and (n.first_send_at is null or n.first_send_at > now()-interval '23 hours')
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

revoke all on function public.claim_hone_owner_subscription_notice() from public, anon, authenticated, service_role;
grant execute on function public.claim_hone_owner_subscription_notice() to service_role;

commit;
