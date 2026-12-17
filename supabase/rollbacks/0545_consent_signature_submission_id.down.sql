-- Rollback of 0545 (Duet D-1). Drops the submission-id index and column. Writes no signature data and removes
-- no consent evidence: the column only lets a repeated submission find its first row. Roll the portal change
-- that sends submission_id back FIRST; after this, an application that still inserts submission_id fails to sign.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.client_consent_signatures_submission_uniq') is null then
    raise exception '0545 rollback: 0545 is not applied; refusing' using errcode = '55000';
  end if;
end;
$$;

drop index public.client_consent_signatures_submission_uniq;
alter table public.client_consent_signatures drop column submission_id;

commit;
