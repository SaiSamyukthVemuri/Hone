-- 0504 · Versioned Terms and Privacy acceptance: a register of document versions and an append-only acceptance ledger.
--
-- HELD · PREPARE-ONLY. Never applied without explicit per-change approval.
-- ORDER: apply this BEFORE the application change ships
--
-- Purpose. Until now the current policy versions were SQL constants ('2026-05-22', 0141), and an acceptance was four
-- columns on the membership row, overwritten in place (0027, 0141, 0218). This records, per user, which version of
-- each document they accepted, when, with the hashed IP and user agent, and keeps every acceptance.
--   1. legal_document_versions: one row per published version of 'terms' or 'privacy', with the SHA-256 of its text,
--      whether it is a material change, when notice started and when it takes effect. A material version takes effect
--      at least 30 days after its notice starts (the 30-day notice the Terms and Privacy Policy promise). Only the
--      2026-05-22 seed rows may lack a text hash. At most one version of a document takes effect at any instant.
--      No API role can write it: a new version is published by migration.
--   2. current_terms_version() and current_privacy_version() keep their names, return type and grants, so 0141, 0218
--      and 0447 keep working. They become STABLE and return the version with the latest effective_at at or before
--      now(). No index, constraint, default, policy or view depends on them (pg_depend read on the 0499 chain).
--   3. legal_acceptances: the ledger. No foreign key to auth.users or studios: the evidence outlives both.
--   4. Backfill: one 'legacy_column' row per (version, accepted_at) pair on practitioners and studio_receptionists
--      whose user is still linked. Running it again adds nothing. An unregistered legacy version stops the apply.
--   5. record_legal_acceptance(...): service role only. Refuses a version that is not current (SQLSTATE HN504),
--      writes the terms and privacy rows, and stamps the four legacy columns on the user's memberships in the given
--      studio so the existing readers keep working.
--   6. legal_reacceptance_required(): authenticated only. For the caller, each document whose latest accepted
--      version is not the current one.
--
-- Not covered here (application work): link_invited_membership (0141, 0218, 0447) still writes only the legacy
-- columns. Until /accept-invitation calls record_legal_acceptance, an acceptance made there is not in the ledger,
-- and legal_reacceptance_required() lists that user.
--
-- Destructive operations: none. Two tables and three functions are created, and two function bodies are replaced
-- with the same signature and grants. The only DML is the seed INSERT and the backfill INSERT. No existing row is
-- updated or deleted, and no existing table gains or loses a column or constraint.
--
-- Rollback: supabase/rollbacks/0504_legal_acceptances.down.sql. It refuses while the ledger holds an acceptance
-- recorded after 0504 or a version beyond the seed is registered, because dropping them destroys evidence.

begin;

set local lock_timeout = '5s';

create table public.legal_document_versions (
  document text not null check (document in ('terms', 'privacy')),
  version text not null check (version ~ '^\d{4}-\d{2}-\d{2}$'),
  text_sha256 text check (text_sha256 is null or text_sha256 ~ '^[0-9a-f]{64}$'),
  material boolean not null,
  notice_starts_at timestamptz,
  effective_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (document, version),
  constraint legal_document_versions_one_per_instant unique (document, effective_at),
  constraint legal_document_versions_hash_required check (text_sha256 is not null or version = '2026-05-22'),
  constraint legal_document_versions_material_notice
    check (not material or (notice_starts_at is not null and effective_at - notice_starts_at >= interval '30 days')),
  constraint legal_document_versions_notice_before_effect
    check (notice_starts_at is null or notice_starts_at <= effective_at)
);

insert into public.legal_document_versions (document, version, text_sha256, material, notice_starts_at, effective_at)
values ('terms', '2026-05-22', null, false, null, timestamptz '2026-05-22 00:00:00+00'),
       ('privacy', '2026-05-22', null, false, null, timestamptz '2026-05-22 00:00:00+00');

create table public.legal_acceptances (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  user_id uuid not null,
  studio_id uuid,
  signup_attempt_id uuid,
  document text not null,
  version text not null,
  context text not null check (context in (
    'legacy_column', 'invitation', 'receptionist_invitation', 'paid_signup', 'another_studio', 'reacceptance')),
  accepted_at timestamptz not null default now(),
  ip_hash text check (ip_hash is null or ip_hash ~ '^[0-9a-f]{64}$'),
  user_agent_hash text check (user_agent_hash is null or user_agent_hash ~ '^[0-9a-f]{64}$'),
  constraint legal_acceptances_version_fk
    foreign key (document, version) references public.legal_document_versions (document, version),
  constraint legal_acceptances_context_shape check (case
    when context in ('legacy_column', 'invitation', 'receptionist_invitation') then studio_id is not null
    when context in ('paid_signup', 'another_studio') then signup_attempt_id is not null
    else true end)
);
create index legal_acceptances_latest_idx on public.legal_acceptances (user_id, document, seq desc);

create function public.legal_record_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'This record is append-only.' using errcode = '42501';
end;
$$;

create trigger legal_document_versions_immutable
  before update or delete on public.legal_document_versions
  for each row execute function public.legal_record_immutable();
create trigger legal_document_versions_no_truncate
  before truncate on public.legal_document_versions
  for each statement execute function public.legal_record_immutable();
create trigger legal_acceptances_immutable
  before update or delete on public.legal_acceptances
  for each row execute function public.legal_record_immutable();
create trigger legal_acceptances_no_truncate
  before truncate on public.legal_acceptances
  for each statement execute function public.legal_record_immutable();

create or replace function public.current_terms_version()
returns text language sql stable
set search_path = pg_catalog, pg_temp
as $$
  select v.version from public.legal_document_versions v
   where v.document = 'terms' and v.effective_at <= now()
   order by v.effective_at desc
   limit 1
$$;

create or replace function public.current_privacy_version()
returns text language sql stable
set search_path = pg_catalog, pg_temp
as $$
  select v.version from public.legal_document_versions v
   where v.document = 'privacy' and v.effective_at <= now()
   order by v.effective_at desc
   limit 1
$$;

-- LEGACY BACKFILL BEGIN
create or replace temporary view legal_acceptance_legacy_pairs as
select distinct m.user_id, m.studio_id, d.document, d.version, d.accepted_at
  from (select user_id, studio_id, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at
          from public.practitioners
        union all
        select user_id, studio_id, terms_version, terms_accepted_at, privacy_version, privacy_accepted_at
          from public.studio_receptionists) m
 cross join lateral (values ('terms', m.terms_version, m.terms_accepted_at),
                            ('privacy', m.privacy_version, m.privacy_accepted_at)) d (document, version, accepted_at)
 where m.user_id is not null and d.version is not null and d.accepted_at is not null;

do $$
declare
  v_unknown text;
begin
  select string_agg(distinct l.document || ' ' || l.version, ', ') into v_unknown
    from legal_acceptance_legacy_pairs l
   where not exists (select 1 from public.legal_document_versions v
                      where v.document = l.document and v.version = l.version);
  if v_unknown is not null then
    raise exception '0504: legacy acceptances name unregistered versions: %', v_unknown using errcode = '23503';
  end if;
end;
$$;

insert into public.legal_acceptances (user_id, studio_id, document, version, context, accepted_at)
select l.user_id, l.studio_id, l.document, l.version, 'legacy_column', l.accepted_at
  from legal_acceptance_legacy_pairs l
 where not exists (select 1 from public.legal_acceptances a
                    where a.context = 'legacy_column' and a.user_id = l.user_id and a.studio_id = l.studio_id
                      and a.document = l.document and a.version = l.version and a.accepted_at = l.accepted_at)
 order by l.accepted_at, l.user_id, l.studio_id, l.document;

drop view legal_acceptance_legacy_pairs;
-- LEGACY BACKFILL END

create function public.record_legal_acceptance(
  p_user_id uuid,
  p_studio_id uuid,
  p_signup_attempt_id uuid,
  p_context text,
  p_terms_version text,
  p_privacy_version text,
  p_ip_hash text,
  p_user_agent_hash text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_now timestamptz := now();
begin
  if p_user_id is null then
    raise exception 'record_legal_acceptance: a user is required' using errcode = '22023';
  end if;
  if p_context is null
     or p_context not in ('invitation', 'receptionist_invitation', 'paid_signup', 'another_studio', 'reacceptance') then
    raise exception 'record_legal_acceptance: unknown context' using errcode = '22023';
  end if;
  if p_terms_version is distinct from public.current_terms_version()
     or p_privacy_version is distinct from public.current_privacy_version() then
    raise exception 'record_legal_acceptance: version is not current' using errcode = 'HN504';
  end if;

  insert into public.legal_acceptances
    (user_id, studio_id, signup_attempt_id, document, version, context, accepted_at, ip_hash, user_agent_hash)
  values
    (p_user_id, p_studio_id, p_signup_attempt_id, 'terms', p_terms_version, p_context, v_now, p_ip_hash, p_user_agent_hash),
    (p_user_id, p_studio_id, p_signup_attempt_id, 'privacy', p_privacy_version, p_context, v_now, p_ip_hash, p_user_agent_hash);

  if p_studio_id is not null then
    update public.practitioners
       set terms_accepted_at = v_now, terms_version = p_terms_version,
           privacy_accepted_at = v_now, privacy_version = p_privacy_version
     where user_id = p_user_id and studio_id = p_studio_id;
    update public.studio_receptionists
       set terms_accepted_at = v_now, terms_version = p_terms_version,
           privacy_accepted_at = v_now, privacy_version = p_privacy_version
     where user_id = p_user_id and studio_id = p_studio_id;
  end if;
end;
$$;

create function public.legal_reacceptance_required()
returns table (document text, required_version text, accepted_version text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select c.document, c.version, a.version
    from (values ('terms', public.current_terms_version()),
                 ('privacy', public.current_privacy_version())) c (document, version)
    left join lateral (
      select l.version
        from public.legal_acceptances l
       where l.user_id = auth.uid() and l.document = c.document
       order by l.seq desc
       limit 1) a on true
   where auth.uid() is not null
     and a.version is distinct from c.version
$$;

alter table public.legal_document_versions enable row level security;
alter table public.legal_acceptances enable row level security;

revoke all on table public.legal_document_versions from public, anon, authenticated, service_role;
revoke all on table public.legal_acceptances from public, anon, authenticated, service_role;
grant select on table public.legal_document_versions to anon, authenticated, service_role;
grant select on table public.legal_acceptances to authenticated;

create policy "legal_document_versions: anyone reads published versions"
  on public.legal_document_versions for select to anon, authenticated
  using (true);
create policy "legal_acceptances: a user reads their own acceptances"
  on public.legal_acceptances for select to authenticated
  using (user_id = (select auth.uid()));

revoke execute on function public.record_legal_acceptance(uuid, uuid, uuid, text, text, text, text, text) from public;
revoke execute on function public.record_legal_acceptance(uuid, uuid, uuid, text, text, text, text, text) from anon;
revoke execute on function public.record_legal_acceptance(uuid, uuid, uuid, text, text, text, text, text) from authenticated;
grant execute on function public.record_legal_acceptance(uuid, uuid, uuid, text, text, text, text, text) to service_role;

revoke execute on function public.legal_reacceptance_required() from public;
revoke execute on function public.legal_reacceptance_required() from anon;
revoke execute on function public.legal_reacceptance_required() from service_role;
grant execute on function public.legal_reacceptance_required() to authenticated;

revoke execute on function public.legal_record_immutable() from public;
revoke execute on function public.legal_record_immutable() from anon;
revoke execute on function public.legal_record_immutable() from authenticated;
revoke execute on function public.legal_record_immutable() from service_role;

commit;
