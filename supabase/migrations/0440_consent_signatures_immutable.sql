-- 0440 (HON-168, launch readiness B5). A client_consent_signatures row is never changed once written, by
-- any role (RLS already denied authenticated updates; the service role could still rewrite one). Delete is
-- left alone, so a client or studio delete still cascades. No current code updates a signature.
-- EXISTING ROWS: a trigger judges only future updates, so no existing row can violate it (no NOT VALID needed).

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.client_consent_signatures') is null then
    raise exception '0440: the table this migration guards is missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.client_consent_signatures_immutable()') is not null then
    raise exception '0440: the guard this migration creates already exists' using errcode = 'check_violation';
  end if;
end;
$$;

create function public.client_consent_signatures_immutable() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if new is distinct from old then
    raise exception 'client_consent_signatures: a signature cannot be changed once written'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.client_consent_signatures_immutable() from public, anon, authenticated, service_role;
create trigger client_consent_signatures_immutable before update on public.client_consent_signatures
  for each row execute function public.client_consent_signatures_immutable();

commit;
