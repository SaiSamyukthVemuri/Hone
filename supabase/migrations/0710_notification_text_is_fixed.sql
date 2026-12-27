-- 0710 — HON-33: direct rights on practitioner_notifications are limited to what the application uses.
-- ORDER: apply this BEFORE the application change ships
-- (every application version works with or without it: mark-as-read writes read_at only)
--
-- authenticated reads the table and writes read_at; the server writes everything else. No policy, function or row changes. Works with or
-- without 0568.
begin;

set local lock_timeout = '5s';

revoke all on table public.practitioner_notifications from public, anon, authenticated;
grant select on table public.practitioner_notifications to authenticated;
grant update (read_at) on table public.practitioner_notifications to authenticated;

do $after$
declare
  t constant regclass := 'public.practitioner_notifications'::regclass;
  v_priv text;
begin
  if not (select relrowsecurity from pg_catalog.pg_class where oid = t) then
    raise exception '0710 refuses to commit: row-level security is not on';
  end if;
  foreach v_priv in array array['select', 'insert', 'update', 'references'] loop
    if pg_catalog.has_any_column_privilege('anon', t, v_priv) then
      raise exception '0710 refuses to commit: anon still holds %', v_priv;
    end if;
  end loop;
  foreach v_priv in array array['insert', 'update', 'delete', 'truncate', 'references', 'trigger', 'maintain'] loop
    if pg_catalog.has_table_privilege('anon', t, v_priv) or pg_catalog.has_table_privilege('authenticated', t, v_priv) then
      raise exception '0710 refuses to commit: a client role still holds %', v_priv;
    end if;
  end loop;
  if (select pg_catalog.array_agg(a.attname::text order by a.attname) from pg_catalog.pg_attribute a
       where a.attrelid = t and a.attnum > 0 and not a.attisdropped
         and (pg_catalog.has_column_privilege('authenticated', t, a.attnum, 'update') or pg_catalog.has_column_privilege('authenticated', t, a.attnum, 'insert')))
     is distinct from array['read_at'] then
    raise exception '0710 refuses to commit: authenticated must be able to change read_at and nothing else';
  end if;
  if not pg_catalog.has_table_privilege('authenticated', t, 'select') then
    raise exception '0710 refuses to commit: authenticated lost select';
  end if;
  foreach v_priv in array array['select', 'insert', 'update', 'delete'] loop
    if not pg_catalog.has_table_privilege('service_role', t, v_priv) then
      raise exception '0710 refuses to commit: service_role lost %', v_priv;
    end if;
  end loop;
end
$after$;

commit;
