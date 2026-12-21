-- ORDER: apply this BEFORE the application change ships
-- The existing 'all' resolver covers future studios without membership or signup writes.
begin;
set local lock_timeout = '5s';

lock table public.platform_rollouts in access exclusive mode;

do $$
declare
  item record;
  applied_at timestamptz;
begin
  -- A retry must never override an emergency stop or overwrite the original recovery receipt.
  if not exists (
    select 1 from pg_constraint where conrelid = 'public.platform_rollouts'::regclass
      and conname = 'platform_rollouts_machine_switches_mode_check'
  ) then
    if (select count(distinct target_id) from public.admin_action_events
        where target_type = 'studio_availability' and source = 'migration'
          and action = 'studio_availability_0574' and outcome = 'succeeded'
          and target_id in ('studio_taxes', 'machine_switches', 'charting_new_view_xcell')) = 3 then
      return;
    end if;
    raise exception '0574 refused: unexpected machine constraint state';
  end if;
  -- Keep the general off/pilot/all check and every other feature's restrictions.
  alter table public.platform_rollouts drop constraint if exists platform_rollouts_machine_switches_mode_check;
  if (select count(*) from public.platform_rollouts
      where key in ('studio_taxes', 'machine_switches', 'charting_new_view_xcell')) <> 3 then
    raise exception '0574 refused: missing rollout';
  end if;

  for item in select key, mode, updated_at from public.platform_rollouts
              where key in ('studio_taxes', 'machine_switches', 'charting_new_view_xcell') order by key
  loop
    applied_at := item.updated_at;
    if item.mode <> 'all' then
      -- As in 0499, never resume dormant collection by widening a tax rollout.
      if item.key = 'studio_taxes' then
        if current_setting('transaction_isolation') <> 'read committed' or exists (
          select 1 from (
            select distinct on (studio_id) collection from public.studio_tax_settings
            order by studio_id, version desc
          ) latest where collection is distinct from 'off'
        ) then
          raise exception '0574 refused: review tax collection before widening availability';
        end if;
      end if;
      update public.platform_rollouts set mode = 'all', updated_by = null, updated_at = clock_timestamp()
        where key = item.key returning updated_at into applied_at;
    end if;
    insert into public.admin_action_events (target_type, target_id, action, outcome, source, metadata, created_at)
    values ('studio_availability', item.key, 'studio_availability_0574', 'succeeded', 'migration',
            jsonb_build_object('mode_before', item.mode, 'mode_after', 'all', 'applied_at', applied_at), clock_timestamp());
  end loop;
end;
$$;
commit;
