-- Restore the recorded modes only while they are still the ones installed by 0574.
begin;
set local lock_timeout = '5s';
lock table public.platform_rollouts in access exclusive mode;
do $$
declare
  k text;
  receipt jsonb;
  prior text;
begin
  if exists (
    select 1 from pg_constraint where conrelid = 'public.platform_rollouts'::regclass
      and conname = 'platform_rollouts_machine_switches_mode_check'
  ) then
    return;
  end if;
  foreach k in array array['studio_taxes', 'machine_switches', 'charting_new_view_xcell'] loop
    select metadata into receipt from public.admin_action_events
      where target_type = 'studio_availability' and target_id = k and source = 'migration'
        and action = 'studio_availability_0574' and outcome = 'succeeded'
      order by created_at desc limit 1;
    prior := receipt ->> 'mode_before';
    if prior is null or prior not in ('off', 'pilot', 'all') or not exists (
      select 1 from public.platform_rollouts where key = k and mode = 'all'
        and updated_at = (receipt ->> 'applied_at')::timestamptz
    ) then
      raise exception '0574 rollback refused: missing receipt or changed mode for %', k;
    end if;
    if prior <> 'all' then
      if k = 'studio_taxes' and (current_setting('transaction_isolation') <> 'read committed' or exists (
        select 1 from (
          select distinct on (studio_id) collection from public.studio_tax_settings
          order by studio_id, version desc
        ) latest where collection is distinct from 'off'
      )) then
        raise exception '0574 rollback refused: review active tax collection';
      end if;
      update public.platform_rollouts set mode = prior, updated_by = null, updated_at = clock_timestamp() where key = k;
    end if;
    insert into public.admin_action_events (target_type, target_id, action, outcome, source, metadata, created_at)
    values ('studio_availability', k, 'studio_availability_0574_reverted', 'succeeded', 'migration',
            jsonb_build_object('mode_before', 'all', 'mode_after', prior), clock_timestamp());
  end loop;
  alter table public.platform_rollouts add constraint platform_rollouts_machine_switches_mode_check
    check (key <> 'machine_switches' or mode in ('off', 'pilot'));
end;
$$;
commit;
