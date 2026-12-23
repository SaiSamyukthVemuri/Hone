-- 0406 DOWN: restore 0389's request_hone_subscription_change, byte for byte, where a 'cancel' request may replace a pending
-- tier change again. Function-only: no table, column or row is touched, so nothing recorded can be lost and nothing needs
-- refusing. ORDER: roll back 0430 first (its down restores 0406's body), then this file; deploy the 0389-era application
-- with it. IDEMPOTENT: CREATE OR REPLACE over either body, so a second run leaves the same definition. The grants are
-- restated by name (CREATE OR REPLACE keeps them; restating makes the file correct on its own).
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
  if a.change_id is distinct from p_version or (a.change_target is not null and p_target<>'cancel') then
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
