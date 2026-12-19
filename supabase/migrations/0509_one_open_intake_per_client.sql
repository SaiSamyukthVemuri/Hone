-- ORDER: deploy-first (deploy the application, then apply; the old application on this schema is NOT supported, so an application rollback after the apply runs this migration's rollback first)
-- HON-283: a client has at most one open (in_progress, not deleted) intake per studio. Concurrent finish-page loads, refreshes
-- and retries each ran "look for an open intake, else insert one" and could both insert. History (submitted/reviewed rows,
-- deleted rows) is unaffected. The preflight refuses, without changing any row, if production already holds duplicates.
begin;
set local lock_timeout = '5s';

do $$
declare
  v_clients integer;
begin
  select count(*) into v_clients
  from (
    select studio_id, client_id
    from public.client_intake_forms
    where status = 'in_progress' and deleted_at is null
    group by studio_id, client_id
    having count(*) > 1
  ) d;
  if v_clients > 0 then
    raise exception 'HON-283: % client(s) hold more than one open intake; resolve them before applying 0509', v_clients;
  end if;
end $$;

create unique index client_intake_forms_one_open_per_client
  on public.client_intake_forms (studio_id, client_id)
  where status = 'in_progress' and deleted_at is null;

comment on index public.client_intake_forms_one_open_per_client is
  'HON-283: at most one open intake per studio and client; creation treats 23505 as reuse of the open row.';

commit;
