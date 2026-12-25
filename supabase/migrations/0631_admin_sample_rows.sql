-- ORDER: apply this BEFORE the application change ships
-- 0631: the sample business of the Kappa test site. It lives in one table of its own, so a sample amount can never stand in a real
-- total. Nothing else reads this table. The application offers it only where KAPPA_OWNER_ACCEPTANCE is set; elsewhere it stays empty.
-- load_hone_sample puts the given rows in place of the old ones in one step. remove_hone_sample empties the table.
-- keep_hone_sample_review keeps what an operator reviewed in the sample, so that a sample review never enters the real reviews.
-- Rollback: supabase/rollbacks/0631_admin_sample_rows.down.sql, at any time.
-- Proved in tests/db/admin-money-0630.db.test.ts.
begin;
set local lock_timeout = '5s';

create table public.hone_sample_rows (
  kind text not null check (kind in ('entry', 'change', 'studio', 'person', 'cost', 'receipt', 'invitation', 'invoice_review', 'registration_review')),
  id   text not null check (length(id) between 1 and 40),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  primary key (kind, id)
);
alter table public.hone_sample_rows enable row level security;
revoke all on public.hone_sample_rows from public, anon, authenticated, service_role;
grant select on public.hone_sample_rows to service_role;

create function public.load_hone_sample(p_rows jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  loaded integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('hone_sample_rows', 0));
  delete from public.hone_sample_rows where true;
  insert into public.hone_sample_rows (kind, id, body)
  select r.kind, r.id, r.body from jsonb_to_recordset(p_rows) as r(kind text, id text, body jsonb);
  get diagnostics loaded = row_count;
  return loaded;
end $$;

create function public.keep_hone_sample_review(p_kind text, p_id text, p_body jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_kind is null or p_kind not in ('invoice_review', 'registration_review') then
    raise exception 'not_a_sample_review' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('hone_sample_rows', 0));
  if not exists (select 1 from public.hone_sample_rows where kind = 'studio') then
    return false;
  end if;
  insert into public.hone_sample_rows (kind, id, body) values (p_kind, p_id, p_body)
  on conflict (kind, id) do update set body = excluded.body;
  return true;
end $$;

create function public.remove_hone_sample() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
begin
  delete from public.hone_sample_rows where true;
  get diagnostics removed = row_count;
  return removed;
end $$;

revoke all on function public.load_hone_sample(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.keep_hone_sample_review(text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.remove_hone_sample() from public, anon, authenticated, service_role;
grant execute on function public.load_hone_sample(jsonb) to service_role;
grant execute on function public.keep_hone_sample_review(text, text, jsonb) to service_role;
grant execute on function public.remove_hone_sample() to service_role;

commit;
