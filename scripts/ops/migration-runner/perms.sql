-- hone-migrate perms fingerprint over public (read-only): table and function grants, row level security switches and policies.
-- Same relation and function set as the sealed c08 catalog read. Role NAMES only, never oids; grant lists sorted.
select pg_catalog.md5(pg_catalog.string_agg(x, E'\n' order by x)) as md5, pg_catalog.count(*) as entries from (
    select 'rel|' || c.relname || '|' || c.relkind::text
           || '|' || coalesce((select pg_catalog.string_agg(a.g, ',' order by a.g) from (select u::text as g from pg_catalog.unnest(c.relacl) u) a), '<default>')
           || '|' || c.relrowsecurity::text || '|' || c.relforcerowsecurity::text
      from pg_catalog.pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f','S','i')
       and not exists (select 1 from pg_catalog.pg_depend d where d.classid = 'pg_catalog.pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
    union all
    select 'pol|' || c.relname || '|' || p.polname || '|' || p.polcmd::text || '|' || p.polpermissive::text
           || '|' || coalesce((select pg_catalog.string_agg(q.n, ',' order by q.n) from (select case when r = 0 then 'public' else pg_catalog.pg_get_userbyid(r)::text end as n from pg_catalog.unnest(p.polroles) r) q), '')
           || '|' || coalesce(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '')
           || '|' || coalesce(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '')
      from pg_catalog.pg_policy p join pg_catalog.pg_class c on c.oid = p.polrelid where c.relnamespace = 'public'::regnamespace
    union all
    select 'fn|' || p.oid::regprocedure::text
           || '|' || coalesce((select pg_catalog.string_agg(a.g, ',' order by a.g) from (select u::text as g from pg_catalog.unnest(p.proacl) u) a), '<default>')
           || '|' || p.prosecdef::text || '|' || coalesce(pg_catalog.array_to_string(p.proconfig, ','), '') || '|' || pg_catalog.pg_get_userbyid(p.proowner)::text
      from pg_catalog.pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.oid <> pg_catalog.to_regprocedure('public.save_client_card_on_file_ordered(uuid,uuid,text,boolean,text,text,text,text,text,integer,integer,uuid,text,bigint)')
       and not exists (select 1 from pg_catalog.pg_depend d where d.classid = 'pg_catalog.pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  ) s(x);
