-- Separate approval and sealed transaction required. This only enrolls ready studios.
-- The sealed caller pins the deployment mode, external prerequisites and exact initial cohort.
do $cutover$
declare
  target text := current_setting('hone.booking_card_target', true);
  expected text := current_setting('hone.booking_card_cohort', true);
  actual text;
  source_table text;
begin
  if target is null or target not in ('live', 'test') then
    raise exception 'Missing booking card environment';
  end if;
  perform set_config('lock_timeout','3s',true);
  lock table public.studios in access exclusive mode;
  lock table public.studio_payment_settings, public.studio_payment_jurisdictions,
    public.consent_form_templates in share row exclusive mode;
  if exists (select from public.studios where booking_all_card_mode is not null) then
    raise exception 'Unexpected rollout baseline';
  end if;
  select string_agg(s.id::text,',' order by s.id) into actual
    from public.studios s where public.booking_card_eligible(s,target);
  if actual is null or actual is distinct from expected then
    raise exception 'Ready studio cohort changed or empty';
  end if;

  alter table public.studios drop constraint studios_booking_card_rollout;
  execute format('create trigger studios_booking_card_scope before insert or update on public.studios
    for each row execute function public.booking_card_enforce_scope(%L)', target);
  foreach source_table in array array['studio_payment_settings','studio_payment_jurisdictions','consent_form_templates'] loop
    execute format('create constraint trigger booking_card_recheck after insert or update or delete on public.%I
      deferrable initially deferred for each row execute function public.booking_card_recheck_studio(%L)', source_table,target);
  end loop;
  update public.studios s set booking_card_policy='required' where public.booking_card_eligible(s,target);
  select string_agg(s.id::text,',' order by s.id) into actual
    from public.studios s where s.booking_all_card_mode=target and s.booking_card_policy='required';
  if actual is distinct from expected then raise exception 'Card rollout verification failed'; end if;
end
$cutover$;
