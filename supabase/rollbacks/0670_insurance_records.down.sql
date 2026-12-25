-- Undo 0670. Refuses while any studio has insurance records, unless the operator says the records may go:
--   set local hone.insurance_rollback_confirmed = 'yes';
-- To hide insurance without losing anything, set the 'insurance' rollout to 'off' instead. The files in the
-- insurance-documents bucket are not deleted here.
begin;
do $$
declare v_keys text[]; v_def text;
begin
  if to_regclass('public.insurance_claims') is not null then raise exception '0670 down: undo 0671 first' using errcode = 'check_violation'; end if;
  if exists (select 1 from public.insurance_history) and coalesce(current_setting('hone.insurance_rollback_confirmed', true), '') <> 'yes' then
    raise exception '0670 down: insurance records exist' using errcode = 'check_violation';
  end if;
  if to_regclass('storage.objects') is not null then
    drop policy if exists insurance_documents_file_read on storage.objects;
    drop policy if exists insurance_documents_file_write on storage.objects;
  end if;
  delete from public.platform_rollout_studios where rollout_key = 'insurance';
  delete from public.platform_rollouts where key = 'insurance';
  select pg_get_constraintdef(c.oid) into v_def from pg_constraint c where c.conrelid = 'public.platform_rollouts'::regclass and c.conname = 'platform_rollouts_key_check';
  select array_agg(m[1]) into v_keys from regexp_matches(v_def, '''([a-z0-9_]+)''', 'g') m where m[1] <> 'insurance';
  alter table public.platform_rollouts drop constraint platform_rollouts_key_check;
  execute format('alter table public.platform_rollouts add constraint platform_rollouts_key_check check (key in (%s))', (select string_agg(quote_literal(k), ', ') from unnest(v_keys) k));
end;
$$;
drop function public.insurance_visit_facts(uuid, date, date, uuid, uuid), public.insurance_approval_use(uuid, uuid, timestamptz, uuid), public.insurance_keep_visits(uuid, uuid, uuid);
drop function public.insurance_visit_row(uuid);
drop table public.insurance_history, public.insurance_visits, public.insurance_documents, public.insurance_checks, public.insurance_authorizations, public.insurance_cases, public.insurance_payers, public.insurance_practitioners, public.insurance_settings cascade;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'insurance\_%' loop
    execute 'drop function ' || f.sig || ' cascade';
  end loop;
end;
$$;
commit;
