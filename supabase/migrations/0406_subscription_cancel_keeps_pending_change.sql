-- #1878 review (Codex P2 on 0389): a cancellation request must not replace a pending tier change.
--
-- 0389 let 'cancel' overwrite change_id and change_target while a solo/studio change was still pending. If Stripe had already accepted that
-- tier change and only Hone's own settlement failed, the worker could no longer settle it (finish_hone_subscription_change looks the change up by
-- its id), and record_hone_subscription_canceled never writes a plan, so the studio kept the wrong tier and a later restart used it.
--
-- Now any request that finds a DIFFERENT change pending answers 'stale' (the Billing page already shows "Your subscription changed. Review the
-- current details before trying again."). The worker retries every minute until the change settles or Stripe refuses it, after which the owner
-- can cancel. Repeating the SAME pending request still answers 'pending' with its id, exactly as before. Everything else is 0389's body.
-- 0389 is applied on the sandbox, so it stays frozen: this replaces only the function. CREATE OR REPLACE keeps the grants; they are restated by name.
begin;
set local lock_timeout = '5s';

create or replace function public.request_hone_subscription_change(p_studio uuid,p_target text,p_version uuid,p_team_version text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.hone_signup_attempts;
begin
  if p_target is null or p_target not in ('solo','studio','cancel') then return null; end if;
  select * into a from public.hone_signup_attempts where studio_id=p_studio and state='paid'
    and public.is_studio_owner(p_studio) for update;
  if not found then return null; end if;
  if a.canceled_at is not null then return jsonb_build_object('result','canceled'); end if;
  if p_target='solo' and a.user_id<>auth.uid() then
    return jsonb_build_object('result','billing_owner'); end if;
  if a.change_target=p_target then return jsonb_build_object('result','pending','id',a.change_id); end if;
  if a.change_id is distinct from p_version or a.change_target is not null then
    return jsonb_build_object('result','stale'); end if;
  if p_target=a.plan then return jsonb_build_object('result','unchanged'); end if;
  if p_target='solo' and (p_team_version is null or
      p_team_version is distinct from (public.my_hone_solo_impact(p_studio)->>'version')) then
    return jsonb_build_object('result','team_changed');
  end if;
  if p_target<>'cancel' and exists(select from public.hone_renewal_invoices where attempt_id=a.id and former_subscription is null and not paid and failed_at is not null)
    then return jsonb_build_object('result','overdue'); end if;
  update public.hone_signup_attempts set change_id=gen_random_uuid(),change_target=p_target,retry_change_at=now()
    where id=a.id returning * into a;
  return jsonb_build_object('result','pending','id',a.change_id);
end $$;

revoke all on function public.request_hone_subscription_change(uuid,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.request_hone_subscription_change(uuid,text,uuid,text) to authenticated;

commit;
