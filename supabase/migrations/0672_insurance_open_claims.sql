-- ORDER: apply this BEFORE the application change ships
-- 0672: INSURANCE, step 3: an open claim keeps protecting the client after insurance is switched off
--
-- HON-64. Needs 0671. Changes no table and no stored row.
--
-- 0671 answers "is this visit insured?" only while the studio's switch and the rollout are on. Turning either off while a claim
-- was still open made the visit look uninsured, so its whole open amount could be asked of the client.
--
--   insurance_claim_holds   whether a claim still decides what the client owes for a visit, whatever the switches say
--   insurance_covers        also true while such a claim exists. Checkout, the copay and the waiting list all ask it
--   insurance_visit_money   answers the owner by ownership, not by the switch
--   three read policies     the owner keeps reading the studio's own claims, insurer payments and visit choices
--
-- With insurance on, nothing changes. A studio that never had a claim is never covered while insurance is off.
-- Nothing can be written while insurance is off: every command still asks insurance_role.
begin;
set local lock_timeout = '5s';

-- A closed claim counts only where it left a share for the client and the visit was not changed to self-pay since.
create function public.insurance_claim_holds(p_studio_id uuid, p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from public.insurance_claims c
     where c.studio_id = p_studio_id and c.appointment_id = p_appointment_id
       and (c.status not in ('corrected', 'closed')
         or (c.status = 'closed' and c.client_minor is not null
             and not exists (select 1 from public.insurance_visits v where v.appointment_id = c.appointment_id and v.coverage = 'self_pay'))))
$$;
revoke execute on function public.insurance_claim_holds(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.insurance_covers(p_studio_id uuid, p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select public.insurance_claim_holds(p_studio_id, p_appointment_id) or exists (
    select 1 from public.appointments a join public.studios st on st.id = a.studio_id
      join public.insurance_settings s on s.studio_id = a.studio_id and s.enabled and public.platform_rollout_enabled_for('insurance', a.studio_id)
      left join lateral (select * from public.insurance_visit_row(a.id)) v on true
     where a.id = p_appointment_id and a.studio_id = p_studio_id
       and case when v.appointment_id is not null then v.coverage = 'insurance'
                else public.insurance_visit_default(a.studio_id, a.client_id, (a.starts_at at time zone coalesce(st.timezone, 'America/Toronto'))::date, 'primary') is not null end)
$$;

do $$
declare v_def text; v_old constant text := 'public.insurance_role(p_studio_id) = ''owner'''; v_new constant text := 'public.is_studio_owner(p_studio_id)';
begin
  v_def := pg_get_functiondef('public.insurance_visit_money(uuid,uuid[])'::regprocedure);
  if length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) then
    raise exception '0672: insurance_visit_money is not the version this file was written for' using errcode = 'check_violation';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;

alter policy insurance_claims_read on public.insurance_claims using (public.is_studio_owner(studio_id));
alter policy insurance_payments_read on public.insurance_payments using (public.is_studio_owner(studio_id));
alter policy insurance_visits_read on public.insurance_visits using (public.insurance_role(studio_id) is not null or public.is_studio_owner(studio_id));

commit;
