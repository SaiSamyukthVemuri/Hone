-- ORDER: apply this BEFORE the application change ships (the change carries no application code; any order is safe).
-- 0545 (PR-01 of the 2026-07-30 audit; known limitations L19(a) and L20): browser roles keep row access only.
--
-- WHY. Supabase's default privileges give anon and authenticated every table privilege when a table is created, including
-- TRUNCATE, REFERENCES, TRIGGER and MAINTAIN. TRUNCATE ignores row-level security and fires no row trigger, so the grant is
-- the only thing in its way. Earlier migrations removed these table by table; this removes them everywhere in public and
-- stops a new table from getting them back.
--
-- REACHABILITY. Defence in depth, not a reachable hole: PostgREST issues no TRUNCATE or DDL, no application or script code
-- runs TRUNCATE, and no function anon or authenticated can execute runs caller-controlled dynamic SQL. A browser JWT has no
-- path to these privileges today; this keeps it that way if one ever appears.
--
-- WHAT CHANGES.
--   1. anon and authenticated lose TRUNCATE, REFERENCES, TRIGGER and MAINTAIN on every table, view, materialized view and
--      foreign table in public. SELECT, INSERT, UPDATE and DELETE are untouched: each table's row access stays as decided.
--   2. The default privileges postgres applies to new tables in public stop granting those four to anon and authenticated.
--   3. L20: service_role loses TRIGGER on sessions, session_blocks, electrolysis_entries and laser_entries, so it cannot attach
--      a trigger that runs after the 0160 lineage guards. service_role reaches the database only through PostgREST (row
--      commands and RPC calls, never DDL), and no function it can execute creates a trigger. Every other service_role
--      privilege is unchanged.
--
-- NOT CHANGED. No table, column, row, policy, function or function grant. postgres keeps ownership. Sequences and schemas are
-- untouched.
--
-- ROLLBACK. supabase/rollbacks/0545_revoke_client_role_table_ddl_privileges.down.sql (emergency only; it re-opens TRUNCATE).
begin;
set local lock_timeout = '5s';

revoke truncate, references, trigger, maintain on all tables in schema public from anon, authenticated;

alter default privileges for role postgres in schema public
  revoke truncate, references, trigger, maintain on tables from anon, authenticated;

revoke trigger on table public.sessions, public.session_blocks, public.electrolysis_entries, public.laser_entries
  from service_role;

do $check$
declare
  v_left text;
begin
  select string_agg(c.relname || ' ' || r || ' ' || p, ', ' order by 1)
    into v_left
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace,
         unnest(array['anon', 'authenticated']) r,
         unnest(array['TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) p
   where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and pg_catalog.has_table_privilege(r, c.oid, p);
  if v_left is not null then
    raise exception '0545: a browser role still holds a non-row table privilege: %', v_left;
  end if;
  if exists (select 1 from unnest(array['sessions', 'session_blocks', 'electrolysis_entries', 'laser_entries']) t
              where pg_catalog.has_table_privilege('service_role', ('public.' || t)::regclass, 'TRIGGER')) then
    raise exception '0545: service_role still holds TRIGGER on a lineage-guarded clinical table';
  end if;
end
$check$;

commit;
