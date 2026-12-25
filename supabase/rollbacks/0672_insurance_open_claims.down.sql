-- Undo 0672. No record changes. While insurance is off, a visit with an open claim is treated as uninsured again, so do not
-- switch insurance off for a studio with open claims afterwards. Undo this before 0671.
begin;
set local lock_timeout = '5s';
alter policy insurance_visits_read on public.insurance_visits using (public.insurance_role(studio_id) is not null);
alter policy insurance_payments_read on public.insurance_payments using (public.insurance_role(studio_id) = 'owner');
alter policy insurance_claims_read on public.insurance_claims using (public.insurance_role(studio_id) = 'owner');
do $$
declare v_def text; v_new constant text := 'public.is_studio_owner(p_studio_id)'; v_old constant text := 'public.insurance_role(p_studio_id) = ''owner''';
begin
  v_def := pg_get_functiondef('public.insurance_visit_money(uuid,uuid[])'::regprocedure);
  if length(v_def) - length(replace(v_def, v_new, '')) <> length(v_new) then
    raise exception '0672 down: insurance_visit_money is not the version 0672 left' using errcode = 'check_violation';
  end if;
  execute replace(v_def, v_new, v_old);
end;
$$;
create or replace function public.insurance_covers(p_studio_id uuid, p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from public.appointments a join public.studios st on st.id = a.studio_id
      join public.insurance_settings s on s.studio_id = a.studio_id and s.enabled and public.platform_rollout_enabled_for('insurance', a.studio_id)
      left join lateral (select * from public.insurance_visit_row(a.id)) v on true
     where a.id = p_appointment_id and a.studio_id = p_studio_id
       and case when v.appointment_id is not null then v.coverage = 'insurance'
                else public.insurance_visit_default(a.studio_id, a.client_id, (a.starts_at at time zone coalesce(st.timezone, 'America/Toronto'))::date, 'primary') is not null end)
$$;
drop function public.insurance_claim_holds(uuid, uuid);
commit;
