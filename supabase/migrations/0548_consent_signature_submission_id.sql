-- 0548 (Duet D-1, PROVISIONAL NUMBER, HELD for owner review). A portal consent signature submitted twice
-- (a re-tap after a lost response, or a retry after the server already saved it) stored two signature rows.
-- The portal form now carries one submission id per rendered form; this index lets the database keep one row
-- per (studio, client, submission id). Additive only: a nullable column with no default and no backfill, so
-- every existing row keeps submission_id NULL and is outside the partial index. Signatures written without an
-- id (older clients, other callers) behave exactly as before. No function, grant or policy changes; the 0440
-- immutability trigger is untouched because only inserts set this column.
-- ORDER: apply this BEFORE the application change ships
-- (The server change writes the column only when a form sends an id, so the hard dependency is the portal
-- change that sends submission_id; apply-first is declared for the whole release.)

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.client_consent_signatures') is null then
    raise exception '0548: client_consent_signatures is missing' using errcode = 'check_violation';
  end if;
  if exists (select 1 from pg_catalog.pg_attribute
              where attrelid = 'public.client_consent_signatures'::regclass
                and attname = 'submission_id' and not attisdropped) then
    raise exception '0548: submission_id already exists' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.client_consent_signatures add column submission_id uuid;

create unique index client_consent_signatures_submission_uniq
  on public.client_consent_signatures (studio_id, client_id, submission_id)
  where submission_id is not null;

comment on column public.client_consent_signatures.submission_id is
  'One id per rendered portal consent form, so a repeated submission of that form stores one signature. NULL for signatures written without one (all rows before 0548).';

commit;
