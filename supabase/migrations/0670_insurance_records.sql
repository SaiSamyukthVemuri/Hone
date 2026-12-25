-- ORDER: apply this BEFORE the application change ships
-- 0670: INSURANCE, step 1: what a studio records about insurance, and which insurance a visit used
--
-- HON-60, HON-61. Records only. Nothing here talks to an insurer, charges a client or changes a payment.
--
--   insurance_settings         one row per studio. Off until the owner turns it on, and only while the rollout allows it
--   insurance_practitioners    provider numbers and licences the owner enters for a practitioner
--   insurance_payers           the insurers the studio works with, named by the studio
--   insurance_cases            one client's cover with one insurer, for a stretch of dates. A client may have several
--   insurance_authorizations   an approval: number, dates, how much was approved
--   insurance_checks           someone checked eligibility: when, who, where, what was said. Append-only
--   insurance_documents        cards, approvals, referrals, payment statements. The files are in a private bucket
--   insurance_visits           which case and approval a visit used, or that the client paid for it themselves
--   insurance_history          every version of the rows above and every file opened. Append-only
--
-- ACCESS. Owners. Practitioners only when the owner allows it, and never settings or provider numbers. Front desk: none.
-- No role holds a write grant; the commands below are the only writers and take the person from auth.uid().
-- With insurance off for a studio, every read returns nothing. The records stay and come back when it is turned on again.
-- AMOUNTS are whole minor units, with the currency they were written in beside them (amounts_in). They are what a plan says,
-- never money that moved, so the commands that read a studio's payment history (0214, 0500, 0570) do not count them; the
-- names say so. A studio that later changes its country keeps each amount in its own currency.
-- EDIT OR REPLACE. Editing a record corrects it, for past visits too; every version stays in insurance_history. New cover
-- from a date is a new case that replaces the old one, and each visit keeps the case of its own day.
-- A diagnosis is text somebody recorded, with who said it. Hone never writes one.
begin;
set local lock_timeout = '5s';

do $$
declare v_def text; v_keys text[];
begin
  if to_regclass('public.insurance_settings') is not null then
    raise exception '0670: insurance tables already exist' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.session_actor_practitioner(uuid)') is null or to_regprocedure('public.platform_rollout_enabled_for(text,uuid)') is null
     or to_regclass('public.studio_payment_jurisdictions') is null then
    raise exception '0670: a table or function this migration builds on is missing' using errcode = 'check_violation';
  end if;
  -- One more rollout key. The list is read from the live constraint, so a key added by another release is kept.
  select pg_get_constraintdef(c.oid) into v_def from pg_constraint c
   where c.conrelid = 'public.platform_rollouts'::regclass and c.conname = 'platform_rollouts_key_check';
  select array_agg(m[1]) into v_keys from regexp_matches(coalesce(v_def, ''), '''([a-z0-9_]+)''', 'g') m;
  if v_keys is null or 'insurance' = any (v_keys) or exists (select 1 from public.platform_rollouts r where r.key <> all (v_keys)) then
    raise exception '0670: could not read the rollout keys, or insurance is already one' using errcode = 'check_violation';
  end if;
  alter table public.platform_rollouts drop constraint platform_rollouts_key_check;
  execute format('alter table public.platform_rollouts add constraint platform_rollouts_key_check check (key in (%s))',
    (select string_agg(quote_literal(k), ', ') from unnest(v_keys || 'insurance'::text) k));
end;
$$;
insert into public.platform_rollouts (key, mode) values ('insurance', 'off');

-- An object of short texts with known names. Anything else is refused, so a form can't store what no screen shows.
create function public.insurance_texts_valid(p jsonb, p_keys text[]) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp
as $$
  select jsonb_typeof(p) = 'object' and not exists (
    select 1 from jsonb_each(p) e
     where e.key <> all (p_keys) or jsonb_typeof(e.value) <> 'string' or char_length(btrim(e.value #>> '{}')) not between 1 and 1000)
$$;
-- Codes as recorded: [{"code":"...","text":"...","by":"...","on":"YYYY-MM-DD"}]. "by" is who recorded it, and is needed for a diagnosis.
create function public.insurance_codes_valid(p jsonb, p_needs_source boolean) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp
as $$
  select case when jsonb_typeof(p) <> 'array' then false when jsonb_array_length(p) > 12 then false else not exists (
    select 1 from jsonb_array_elements(p) e
     where case when jsonb_typeof(e) <> 'object' then true else
           not public.insurance_texts_valid(e, array['code', 'text', 'by', 'on', 'minutes', 'service_id'])
           or not (e ? 'code' or e ? 'text') or (p_needs_source and not e ? 'by')
           or (e ? 'on' and (e->>'on') !~ '^\d{4}-\d{2}-\d{2}$')
           or (e ? 'minutes' and (e->>'minutes') !~ '^[1-9][0-9]{0,2}$') end) end
$$;

create table public.insurance_settings (
  studio_id           uuid primary key references public.studios (id) on delete cascade,
  enabled             boolean not null default false,
  -- Who else may see and add client insurance: nobody, or every active practitioner.
  practitioner_access boolean not null default false,
  -- Who bills: business_name, address, phone, contact, email, npi, tax_id, taxonomy, place_of_service.
  practice            jsonb not null default '{}'::jsonb constraint insurance_settings_practice_check check (public.insurance_texts_valid(practice,
                        array['business_name', 'address', 'phone', 'contact', 'email', 'npi', 'tax_id', 'taxonomy', 'place_of_service'])),
  -- The studio's own procedure codes, each for a service or for everything.
  codes               jsonb not null default '[]'::jsonb constraint insurance_settings_codes_check check (public.insurance_codes_valid(codes, false)),
  track_approvals     boolean not null default true,
  -- How old a check may be before it is worth asking again.
  check_every_days    integer not null default 30 check (check_every_days between 1 and 366),
  submit_by           text not null default 'office_ally' check (submit_by in ('office_ally', 'insurer_site', 'client', 'other')),
  revision            integer not null default 1,
  updated_at          timestamptz not null default now()
);
create table public.insurance_practitioners (
  id               uuid primary key default gen_random_uuid(),
  studio_id        uuid not null references public.studios (id) on delete cascade,
  practitioner_id  uuid not null,
  details          jsonb not null default '{}'::jsonb constraint insurance_practitioners_details_check check (public.insurance_texts_valid(details,
                     array['name_on_claims', 'npi', 'licence', 'licence_region', 'taxonomy', 'credentials'])),
  revision         integer not null default 1,
  updated_at       timestamptz not null default now(),
  constraint insurance_practitioners_one unique (studio_id, practitioner_id),
  constraint insurance_practitioners_practitioner_fk foreign key (practitioner_id, studio_id) references public.practitioners (id, studio_id)
);
create table public.insurance_payers (
  id           uuid primary key default gen_random_uuid(),
  studio_id    uuid not null references public.studios (id) on delete cascade,
  name         text not null check (char_length(btrim(name)) between 1 and 120),
  -- payer_code is the number the studio's own submission service uses for this insurer.
  details      jsonb not null default '{}'::jsonb constraint insurance_payers_details_check check (public.insurance_texts_valid(details,
                 array['payer_code', 'phone', 'website', 'address', 'notes'])),
  archived_at  timestamptz,
  revision     integer not null default 1,
  updated_at   timestamptz not null default now(),
  constraint insurance_payers_id_studio_key unique (id, studio_id)
);
create unique index insurance_payers_name_key on public.insurance_payers (studio_id, lower(btrim(name))) where archived_at is null;

create table public.insurance_cases (
  id                 uuid primary key default gen_random_uuid(),
  studio_id          uuid not null references public.studios (id) on delete cascade,
  client_id          uuid not null,
  payer_id           uuid not null,
  rank               text not null default 'primary' check (rank in ('primary', 'secondary')),
  starts_on          date,
  ends_on            date,
  amounts_in         text not null check (amounts_in in ('cad', 'usd')),
  copay_minor        integer check (copay_minor between 0 and 200000),
  deductible_minor   integer check (deductible_minor between 0 and 100000000),
  coinsurance_bps    integer check (coinsurance_bps between 0 and 10000),
  details            jsonb not null default '{}'::jsonb constraint insurance_cases_details_check check (public.insurance_texts_valid(details,
                       array['member_id', 'policy_number', 'group_number', 'holder_name', 'holder_relationship', 'holder_birth_date',
                             'record_number', 'referred_by', 'referred_on', 'notes'])),
  diagnoses          jsonb not null default '[]'::jsonb constraint insurance_cases_diagnoses_check check (public.insurance_codes_valid(diagnoses, true)),
  replaces_id        uuid,
  archived_at        timestamptz,
  revision           integer not null default 1,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint insurance_cases_dates_check check (ends_on is null or starts_on is null or ends_on >= starts_on),
  constraint insurance_cases_id_studio_key unique (id, studio_id),
  constraint insurance_cases_id_client_key unique (id, client_id, studio_id),
  constraint insurance_cases_client_fk foreign key (client_id, studio_id) references public.clients (id, studio_id),
  constraint insurance_cases_payer_fk foreign key (payer_id, studio_id) references public.insurance_payers (id, studio_id),
  constraint insurance_cases_replaces_fk foreign key (replaces_id, client_id, studio_id) references public.insurance_cases (id, client_id, studio_id)
);
-- One replacement at a time. A mistaken one can be archived and made again.
create unique index insurance_cases_replaces_key on public.insurance_cases (replaces_id) where archived_at is null;
create index insurance_cases_client_idx on public.insurance_cases (studio_id, client_id);

create table public.insurance_authorizations (
  id            uuid primary key default gen_random_uuid(),
  studio_id     uuid not null references public.studios (id) on delete cascade,
  client_id     uuid not null,
  case_id       uuid not null,
  number        text check (number is null or char_length(btrim(number)) between 1 and 80),
  starts_on     date,
  ends_on       date,
  unit          text not null default 'visits' check (unit in ('visits', 'minutes', 'units')),
  approved      integer check (approved between 1 and 100000),
  -- Used before the studio kept this in Hone, or elsewhere.
  used_before   integer not null default 0 check (used_before between 0 and 100000),
  details       jsonb not null default '{}'::jsonb constraint insurance_authorizations_details_check check (public.insurance_texts_valid(details, array['service', 'notes'])),
  archived_at   timestamptz,
  revision      integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint insurance_authorizations_dates_check check (ends_on is null or starts_on is null or ends_on >= starts_on),
  constraint insurance_authorizations_id_studio_key unique (id, studio_id),
  constraint insurance_authorizations_id_case_key unique (id, case_id, studio_id),
  constraint insurance_authorizations_case_fk foreign key (case_id, client_id, studio_id) references public.insurance_cases (id, client_id, studio_id)
);
create index insurance_authorizations_case_idx on public.insurance_authorizations (studio_id, case_id);

create table public.insurance_checks (
  id             uuid primary key default gen_random_uuid(),
  studio_id      uuid not null references public.studios (id) on delete cascade,
  client_id      uuid not null,
  case_id        uuid not null,
  -- unavailable: nobody could answer. It is never read as covered, and never as refused.
  result         text not null check (result in ('verified', 'needs_review', 'inactive', 'unavailable')),
  -- What was said about electrolysis itself. An active policy alone says nothing about it.
  treatment      text not null default 'not_stated' check (treatment in ('covered', 'not_covered', 'not_stated')),
  checked_at     timestamptz not null,
  next_check_on  date,
  details        jsonb not null default '{}'::jsonb constraint insurance_checks_details_check check (public.insurance_texts_valid(details,
                   array['source', 'reference', 'spoke_to', 'limits', 'notes'])),
  source         text not null default 'manual' check (source in ('manual', 'simulated')),
  recorded_by    uuid not null,
  recorded_at    timestamptz not null default now(),
  request_id     uuid not null,
  constraint insurance_checks_said_check check (result <> 'verified' or details ? 'source'),
  constraint insurance_checks_request_key unique (studio_id, request_id),
  constraint insurance_checks_case_fk foreign key (case_id, client_id, studio_id) references public.insurance_cases (id, client_id, studio_id),
  constraint insurance_checks_actor_fk foreign key (recorded_by, studio_id) references public.practitioners (id, studio_id)
);
create index insurance_checks_case_idx on public.insurance_checks (studio_id, case_id, checked_at desc);

create table public.insurance_documents (
  id                uuid primary key default gen_random_uuid(),
  studio_id         uuid not null references public.studios (id) on delete cascade,
  client_id         uuid not null,
  case_id           uuid,
  authorization_id  uuid,
  kind              text not null check (kind in ('card', 'approval', 'referral', 'clinical', 'payment_statement', 'other')),
  file_name         text not null check (char_length(btrim(file_name)) between 1 and 200),
  media_type        text not null check (media_type in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf')),
  size_bytes        integer not null check (size_bytes between 1 and 10485760),
  sha256            text check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_path      text not null unique check (storage_path = studio_id::text || '/' || id::text),
  expires_on        date,
  state             text not null default 'uploading' check (state in ('uploading', 'ready', 'removed')),
  removed_reason    text check (removed_reason is null or char_length(btrim(removed_reason)) between 1 and 300),
  revision          integer not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint insurance_documents_ready_check check (state <> 'ready' or sha256 is not null),
  constraint insurance_documents_approval_check check (authorization_id is null or case_id is not null),
  constraint insurance_documents_id_studio_key unique (id, studio_id),
  constraint insurance_documents_client_fk foreign key (client_id, studio_id) references public.clients (id, studio_id),
  constraint insurance_documents_case_fk foreign key (case_id, client_id, studio_id) references public.insurance_cases (id, client_id, studio_id),
  constraint insurance_documents_authorization_fk foreign key (authorization_id, case_id, studio_id) references public.insurance_authorizations (id, case_id, studio_id)
);
create index insurance_documents_client_idx on public.insurance_documents (studio_id, client_id);

create table public.insurance_visits (
  appointment_id     uuid primary key,
  studio_id          uuid not null references public.studios (id) on delete cascade,
  client_id          uuid not null,
  coverage           text not null check (coverage in ('insurance', 'self_pay')),
  case_id            uuid,
  -- The version of the case in force for this visit; insurance_history holds it word for word.
  case_revision      integer,
  second_case_id     uuid,
  authorization_id   uuid,
  -- What this visit uses of the approval, when the studio states it. Empty means one visit, or the minutes on the chart.
  uses               integer check (uses between 0 and 1000),
  -- True when a person chose it. A kept default may still take a later approval or replacement for its own day.
  chosen             boolean not null default false,
  revision           integer not null default 1,
  updated_at         timestamptz not null default now(),
  constraint insurance_visits_case_check check ((coverage = 'insurance') = (case_id is not null) and (case_id is null) = (case_revision is null)
    and (coverage = 'insurance' or (second_case_id is null and authorization_id is null)) and (second_case_id is null or second_case_id <> case_id)),
  constraint insurance_visits_visit_fk foreign key (appointment_id, studio_id) references public.appointments (id, studio_id),
  constraint insurance_visits_client_fk foreign key (client_id, studio_id) references public.clients (id, studio_id),
  constraint insurance_visits_case_fk foreign key (case_id, client_id, studio_id) references public.insurance_cases (id, client_id, studio_id),
  constraint insurance_visits_second_fk foreign key (second_case_id, client_id, studio_id) references public.insurance_cases (id, client_id, studio_id),
  constraint insurance_visits_authorization_fk foreign key (authorization_id, case_id, studio_id) references public.insurance_authorizations (id, case_id, studio_id)
);
create index insurance_visits_authorization_idx on public.insurance_visits (studio_id, authorization_id) where authorization_id is not null;
create index insurance_visits_client_idx on public.insurance_visits (studio_id, client_id);

create table public.insurance_history (
  id          bigint generated always as identity primary key,
  studio_id   uuid not null references public.studios (id) on delete cascade,
  subject     text not null,
  subject_id  uuid not null,
  client_id   uuid,
  action      text not null check (action in ('added', 'changed', 'opened', 'exported')),
  revision    integer,
  actor_id    uuid,
  snapshot    jsonb,
  created_at  timestamptz not null default now()
);
create index insurance_history_subject_idx on public.insurance_history (studio_id, subject, subject_id, id desc);

-- A save that changes nothing adds no version.
create function public.insurance_next_version() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare v jsonb := to_jsonb(new); o jsonb := to_jsonb(old);
begin
  if (v - 'updated_at') = (o - 'updated_at') then return old; end if;
  -- A visit row follows its appointment when a booking is linked to the client's own record (0495).
  if (v->>'studio_id') is distinct from (o->>'studio_id') or (tg_table_name <> 'insurance_visits' and (v->>'client_id') is distinct from (o->>'client_id')) then
    raise exception '%: a record never moves to another client or studio', tg_table_name using errcode = '23514';
  end if;
  new.revision := old.revision + 1;
  new.updated_at := now();
  return new;
end;
$$;
-- After the write, so a row that was proposed and not stored leaves no trace.
create function public.insurance_keep_history() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare v jsonb := to_jsonb(new); v_actor uuid;
begin
  if tg_op = 'UPDATE' and old is not distinct from new then return null; end if;
  select p.id into v_actor from public.practitioners p where p.studio_id = new.studio_id and p.user_id = auth.uid() and p.active limit 1;
  insert into public.insurance_history (studio_id, subject, subject_id, client_id, action, revision, actor_id, snapshot)
  values (new.studio_id, tg_table_name, coalesce(v->>'id', v->>'appointment_id', v->>'studio_id')::uuid, (v->>'client_id')::uuid,
          case tg_op when 'INSERT' then 'added' else 'changed' end, (v->>'revision')::integer, v_actor, v);
  return null;
end;
$$;
create function public.insurance_never_changes() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$ begin raise exception '% is history and cannot be changed', tg_table_name using errcode = '23514'; end; $$;
do $$
declare t text;
begin
  foreach t in array array['insurance_settings', 'insurance_practitioners', 'insurance_payers', 'insurance_cases', 'insurance_authorizations', 'insurance_documents', 'insurance_visits'] loop
    execute format('create trigger %I before update on public.%I for each row execute function public.insurance_next_version()', t || '_version', t);
    execute format('create trigger %I after insert or update on public.%I for each row execute function public.insurance_keep_history()', t || '_history', t);
  end loop;
  foreach t in array array['insurance_checks', 'insurance_history'] loop
    execute format('create trigger %I before update on public.%I for each row execute function public.insurance_never_changes()', t || '_fixed', t);
  end loop;
end;
$$;

create function public.insurance_offered(p_studio_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$ select public.is_studio_owner(p_studio_id) and public.platform_rollout_enabled_for('insurance', p_studio_id) $$;
-- 'owner', 'staff' or null for the signed-in person. Null whenever insurance is off for the studio, whoever asks.
create function public.insurance_role(p_studio_id uuid) returns text
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case when p.role = 'owner' then 'owner' when s.practitioner_access then 'staff' end
    from public.insurance_settings s join public.practitioners p on p.studio_id = s.studio_id and p.user_id = auth.uid() and p.active
   where s.studio_id = p_studio_id and s.enabled and public.platform_rollout_enabled_for('insurance', p_studio_id)
   order by (p.role = 'owner') desc limit 1
$$;
-- What the app needs to show or hide links. available: the owner may turn it on.
create function public.insurance_access(p_studio_id uuid) returns table (available boolean, enabled boolean, role text)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select public.insurance_offered(p_studio_id),
         public.insurance_role(p_studio_id) is not null, public.insurance_role(p_studio_id)
   where public.is_studio_member(p_studio_id)
$$;

do $$
declare t text;
begin
  foreach t in array array['insurance_settings', 'insurance_practitioners', 'insurance_payers', 'insurance_cases', 'insurance_authorizations',
                           'insurance_checks', 'insurance_documents', 'insurance_visits', 'insurance_history'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_read', t,
      case when t = 'insurance_settings' then 'public.insurance_offered(studio_id)'
           when t in ('insurance_practitioners', 'insurance_history') then 'public.insurance_role(studio_id) = ''owner'''
           else 'public.insurance_role(studio_id) is not null' end);
  end loop;
end;
$$;
revoke all on sequence public.insurance_history_id_seq from public, anon, authenticated, service_role;

-- What somebody chose for a visit. A visit moved to another time, once or often, carries the nearest earlier choice.
create function public.insurance_visit_row(p_appointment_id uuid) returns setof public.insurance_visits
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  with recursive chain as (
    select a.id, a.studio_id, a.client_id, a.rescheduled_from_appointment_id as before_id, 0 as step from public.appointments a where a.id = p_appointment_id
    union all
    select b.id, c.studio_id, c.client_id, b.rescheduled_from_appointment_id, c.step + 1
      from chain c join public.appointments b on b.id = c.before_id and b.studio_id = c.studio_id where c.step < 50
  )
  select v.* from chain c join public.insurance_visits v on v.appointment_id = c.id and v.studio_id = c.studio_id and v.client_id = c.client_id order by c.step limit 1
$$;
-- The studio's calendar day of a moment.
create function public.insurance_local_day(p_studio_id uuid, p_at timestamptz) returns date
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$ select (p_at at time zone coalesce(s.timezone, 'America/Toronto'))::date from public.studios s where s.id = p_studio_id $$;
-- An empty start means the day the record was made: it never claims visits from before anyone knew of it.
create function public.insurance_visit_default(p_studio_id uuid, p_client_id uuid, p_day date, p_rank text) returns uuid
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select c.id from public.insurance_cases c
   where c.studio_id = p_studio_id and c.client_id = p_client_id and c.rank = p_rank and c.archived_at is null
     and coalesce(c.starts_on, public.insurance_local_day(p_studio_id, c.created_at)) <= p_day and (c.ends_on is null or c.ends_on >= p_day)
   order by c.starts_on desc nulls last, c.created_at desc limit 1
$$;
create function public.insurance_authorization_default(p_studio_id uuid, p_case_id uuid, p_day date) returns uuid
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select a.id from public.insurance_authorizations a
   where a.studio_id = p_studio_id and a.case_id = p_case_id and a.archived_at is null
     and coalesce(a.starts_on, public.insurance_local_day(p_studio_id, a.created_at)) <= p_day and (a.ends_on is null or a.ends_on >= p_day)
   order by a.ends_on nulls last, a.id limit 1
$$;
-- Keeps the insurance a finished visit used before the client's case changes under it.
create function public.insurance_keep_visits(p_studio_id uuid, p_client_id uuid, p_appointment_id uuid default null) returns void
language sql volatile security definer set search_path = pg_catalog, pg_temp
as $$
  insert into public.insurance_visits (appointment_id, studio_id, client_id, coverage, case_id, case_revision, second_case_id, authorization_id, uses, chosen)
  select a.id, a.studio_id, a.client_id, coalesce(m.coverage, 'insurance'), c.id, c.revision,
         case when m.appointment_id is not null then m.second_case_id else public.insurance_visit_default(a.studio_id, a.client_id, d.on_day, 'secondary') end,
         case when m.appointment_id is not null then m.authorization_id else public.insurance_authorization_default(a.studio_id, c.id, d.on_day) end, m.uses, coalesce(m.chosen, false)
    from public.appointments a
    join public.studios s on s.id = a.studio_id
    cross join lateral (select (a.starts_at at time zone coalesce(s.timezone, 'America/Toronto'))::date as on_day) d
    left join lateral (select * from public.insurance_visit_row(a.id)) m on true
    left join public.insurance_cases c on c.id = case when m.appointment_id is not null then m.case_id else public.insurance_visit_default(a.studio_id, a.client_id, d.on_day, 'primary') end
   where a.studio_id = p_studio_id and a.client_id = p_client_id and a.status = 'completed' and (p_appointment_id is null or a.id = p_appointment_id)
     and (c.id is not null or m.coverage = 'self_pay')
  on conflict (appointment_id) do nothing
$$;
-- 0671 replaces this when claims exist: a visit on a live claim keeps its insurance until the claim is corrected.
create function public.insurance_visit_locked(p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp as $$ select false $$;
-- A finished visit nobody chose for takes the approval that covers its day, also when the letter is entered later or its dates
-- are corrected. Visits with another approval, and visits on a claim, stay as they are.
create function public.insurance_match_approval(p_studio_id uuid, p_authorization_id uuid) returns void
language sql volatile security definer set search_path = pg_catalog, pg_temp
as $$
  update public.insurance_visits v set authorization_id = public.insurance_authorization_default(v.studio_id, v.case_id, public.insurance_local_day(a.studio_id, a.starts_at))
    from public.appointments a, public.insurance_authorizations z
   where z.id = p_authorization_id and z.studio_id = p_studio_id and z.archived_at is null and v.studio_id = z.studio_id and v.case_id = z.case_id and not v.chosen
     and (v.authorization_id is null or v.authorization_id = z.id) and a.id = v.appointment_id and not public.insurance_visit_locked(v.appointment_id)
$$;

create function public.insurance_day(p jsonb, p_key text) returns date
language sql immutable set search_path = pg_catalog, pg_temp
as $$ select nullif(p->>p_key, '')::date $$;
create function public.insurance_whole(p jsonb, p_key text) returns integer
language sql immutable set search_path = pg_catalog, pg_temp
as $$ select nullif(p->>p_key, '')::integer $$;

-- One command for every record a person edits. p_revision is the version the form showed; an older one is refused, so two
-- people never overwrite each other. A new row carries the id its form made: a repeated submit adds nothing, and one sent again
-- with a correction after a lost answer corrects the first.
create function public.insurance_save(p_studio_id uuid, p_kind text, p_id uuid, p_revision integer, p_data jsonb)
returns table (result text, id uuid, revision integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare
  v_role text; v_rev integer; v_client uuid; v_archive boolean; v_case public.insurance_cases%rowtype; v_in text;
begin
  if p_id is null or p_kind is null or jsonb_typeof(p_data) is distinct from 'object' or pg_column_size(p_data) > 60000 then
    return query select 'invalid'::text, null::uuid, null::integer; return;
  end if;
  if p_kind = 'settings' then
    if not public.is_studio_owner(p_studio_id) then return query select 'not_authorized'::text, null::uuid, null::integer; return; end if;
    if not public.platform_rollout_enabled_for('insurance', p_studio_id) then return query select 'not_available'::text, null::uuid, null::integer; return; end if;
  else
    v_role := public.insurance_role(p_studio_id);
    if v_role is null or (v_role <> 'owner' and p_kind not in ('case', 'authorization')) then
      return query select 'not_authorized'::text, null::uuid, null::integer; return;
    end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance:' || p_studio_id::text, 0));
  v_archive := coalesce((p_data->>'archived')::boolean, false);

  if p_kind = 'settings' then
    select s.revision into v_rev from public.insurance_settings s where s.studio_id = p_studio_id;
    if coalesce(v_rev, 0) <> coalesce(p_revision, 0) then return query select 'changed'::text, null::uuid, v_rev; return; end if;
    if (p_data->>'enabled')::boolean and not exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id) then
      return query select 'currency_missing'::text, null::uuid, v_rev; return;
    end if;
    insert into public.insurance_settings as s (studio_id, enabled, practitioner_access, practice, codes, track_approvals, check_every_days, submit_by)
    values (p_studio_id, coalesce((p_data->>'enabled')::boolean, false), coalesce((p_data->>'practitioner_access')::boolean, false),
            coalesce(p_data->'practice', '{}'), coalesce(p_data->'codes', '[]'), coalesce((p_data->>'track_approvals')::boolean, true),
            coalesce(public.insurance_whole(p_data, 'check_every_days'), 30), coalesce(p_data->>'submit_by', 'office_ally'))
    on conflict (studio_id) do update set enabled = excluded.enabled, practitioner_access = excluded.practitioner_access, practice = excluded.practice,
      codes = excluded.codes, track_approvals = excluded.track_approvals, check_every_days = excluded.check_every_days, submit_by = excluded.submit_by
    returning s.revision into v_rev;
    return query select 'saved'::text, p_studio_id, v_rev; return;
  end if;

  if p_kind = 'practitioner' then
    select x.revision into v_rev from public.insurance_practitioners x where x.studio_id = p_studio_id and x.practitioner_id = p_id;
    if coalesce(v_rev, 0) <> coalesce(p_revision, 0) then return query select 'changed'::text, null::uuid, v_rev; return; end if;
    if not exists (select 1 from public.practitioners p where p.id = p_id and p.studio_id = p_studio_id) then return query select 'not_found'::text, null::uuid, null::integer; return; end if;
    insert into public.insurance_practitioners as x (studio_id, practitioner_id, details) values (p_studio_id, p_id, coalesce(p_data->'details', '{}'))
    on conflict (studio_id, practitioner_id) do update set details = excluded.details returning x.revision into v_rev;
    return query select 'saved'::text, p_id, v_rev; return;
  end if;

  if p_kind = 'payer' then
    select x.revision into v_rev from public.insurance_payers x where x.studio_id = p_studio_id and x.id = p_id;
    if v_rev = 1 and p_revision is null then p_revision := 1; end if;
    if coalesce(v_rev, 0) <> coalesce(p_revision, 0) then return query select 'changed'::text, null::uuid, v_rev; return; end if;
    if not v_archive and exists (select 1 from public.insurance_payers x where x.studio_id = p_studio_id and x.id <> p_id and x.archived_at is null
                                   and lower(btrim(x.name)) = lower(btrim(p_data->>'name'))) then
      return query select 'name_taken'::text, null::uuid, v_rev; return;
    end if;
    if v_rev is null then
      insert into public.insurance_payers as x (id, studio_id, name, details) values (p_id, p_studio_id, btrim(p_data->>'name'), coalesce(p_data->'details', '{}')) returning x.revision into v_rev;
    else
      update public.insurance_payers x set name = btrim(p_data->>'name'), details = coalesce(p_data->'details', '{}'),
        archived_at = case when v_archive then coalesce(x.archived_at, now()) end where x.id = p_id returning x.revision into v_rev;
    end if;
    return query select 'saved'::text, p_id, v_rev; return;
  end if;

  if p_kind = 'case' then
    select * into v_case from public.insurance_cases x where x.studio_id = p_studio_id and x.id = p_id for update;
    if v_case.revision = 1 and p_revision is null then p_revision := 1; end if;
    if coalesce(v_case.revision, 0) <> coalesce(p_revision, 0) then return query select 'changed'::text, null::uuid, v_case.revision; return; end if;
    v_client := coalesce(v_case.client_id, (p_data->>'client_id')::uuid);
    if not exists (select 1 from public.clients c where c.id = v_client and c.studio_id = p_studio_id)
       or not exists (select 1 from public.insurance_payers y where y.id = (p_data->>'payer_id')::uuid and y.studio_id = p_studio_id) then
      return query select 'not_found'::text, null::uuid, null::integer; return;
    end if;
    select j.payment_currency into v_in from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id;
    perform public.insurance_keep_visits(p_studio_id, v_client);
    if v_case.id is null then
      if p_data ? 'replaces_id' then
        -- The old cover ends the day before the new one starts, and stays for the visits it covered.
        if public.insurance_day(p_data, 'starts_on') is null then return query select 'start_needed'::text, null::uuid, null::integer; return; end if;
        update public.insurance_cases o set ends_on = least(coalesce(o.ends_on, 'infinity'::date), public.insurance_day(p_data, 'starts_on') - 1)
         where o.id = (p_data->>'replaces_id')::uuid and o.client_id = v_client and o.studio_id = p_studio_id
           and (o.starts_on is null or o.starts_on < public.insurance_day(p_data, 'starts_on'));
        if not found then return query select 'start_needed'::text, null::uuid, null::integer; return; end if;
      end if;
      insert into public.insurance_cases as x (id, studio_id, client_id, payer_id, rank, starts_on, ends_on, amounts_in, copay_minor, deductible_minor, coinsurance_bps, details, diagnoses, replaces_id)
      values (p_id, p_studio_id, v_client, (p_data->>'payer_id')::uuid, coalesce(p_data->>'rank', 'primary'), public.insurance_day(p_data, 'starts_on'), public.insurance_day(p_data, 'ends_on'), v_in,
              public.insurance_whole(p_data, 'copay_minor'), public.insurance_whole(p_data, 'deductible_minor'), public.insurance_whole(p_data, 'coinsurance_bps'),
              coalesce(p_data->'details', '{}'), coalesce(p_data->'diagnoses', '[]'), (p_data->>'replaces_id')::uuid)
      returning x.revision into v_rev;
      -- Visits finished since the new cover began, and kept on the old one only by default, move to it.
      update public.insurance_visits v set case_id = case when v.case_id = (p_data->>'replaces_id')::uuid then p_id else v.case_id end,
             case_revision = case when v.case_id = (p_data->>'replaces_id')::uuid then v_rev else v.case_revision end,
             authorization_id = case when v.case_id <> (p_data->>'replaces_id')::uuid then v.authorization_id end,
             second_case_id = case when v.second_case_id = (p_data->>'replaces_id')::uuid then p_id else v.second_case_id end
        from public.appointments a
       where v.studio_id = p_studio_id and v.client_id = v_client and not v.chosen and (p_data->>'replaces_id')::uuid in (v.case_id, v.second_case_id)
         and a.id = v.appointment_id and public.insurance_local_day(p_studio_id, a.starts_at) >= public.insurance_day(p_data, 'starts_on')
         and not public.insurance_visit_locked(v.appointment_id);
    else
      update public.insurance_cases x set payer_id = (p_data->>'payer_id')::uuid, rank = coalesce(p_data->>'rank', 'primary'), starts_on = public.insurance_day(p_data, 'starts_on'),
        ends_on = public.insurance_day(p_data, 'ends_on'), amounts_in = v_in, copay_minor = public.insurance_whole(p_data, 'copay_minor'), deductible_minor = public.insurance_whole(p_data, 'deductible_minor'),
        coinsurance_bps = public.insurance_whole(p_data, 'coinsurance_bps'), details = coalesce(p_data->'details', '{}'), diagnoses = coalesce(p_data->'diagnoses', '[]'),
        archived_at = case when v_archive then coalesce(x.archived_at, now()) end
       where x.id = p_id returning x.revision into v_rev;
    end if;
    return query select 'saved'::text, p_id, v_rev; return;
  end if;

  if p_kind = 'authorization' then
    select x.revision, x.case_id into v_rev, v_case.id from public.insurance_authorizations x where x.studio_id = p_studio_id and x.id = p_id for update;
    if v_rev = 1 and p_revision is null then p_revision := 1; end if;
    if coalesce(v_rev, 0) <> coalesce(p_revision, 0) then return query select 'changed'::text, null::uuid, v_rev; return; end if;
    select * into v_case from public.insurance_cases x where x.studio_id = p_studio_id and x.id = coalesce(v_case.id, (p_data->>'case_id')::uuid);
    if not found then return query select 'not_found'::text, null::uuid, null::integer; return; end if;
    perform public.insurance_keep_visits(p_studio_id, v_case.client_id);
    if v_rev is null then
      insert into public.insurance_authorizations as x (id, studio_id, client_id, case_id, number, starts_on, ends_on, unit, approved, used_before, details)
      values (p_id, p_studio_id, v_case.client_id, v_case.id, nullif(btrim(p_data->>'number'), ''), public.insurance_day(p_data, 'starts_on'), public.insurance_day(p_data, 'ends_on'),
              coalesce(p_data->>'unit', 'visits'), public.insurance_whole(p_data, 'approved'), coalesce(public.insurance_whole(p_data, 'used_before'), 0), coalesce(p_data->'details', '{}'))
      returning x.revision into v_rev;
    else
      update public.insurance_authorizations x set number = nullif(btrim(p_data->>'number'), ''), starts_on = public.insurance_day(p_data, 'starts_on'), ends_on = public.insurance_day(p_data, 'ends_on'),
        unit = coalesce(p_data->>'unit', 'visits'), approved = public.insurance_whole(p_data, 'approved'), used_before = coalesce(public.insurance_whole(p_data, 'used_before'), 0),
        details = coalesce(p_data->'details', '{}'), archived_at = case when v_archive then coalesce(x.archived_at, now()) end
       where x.id = p_id returning x.revision into v_rev;
    end if;
    perform public.insurance_match_approval(p_studio_id, p_id);
    return query select 'saved'::text, p_id, v_rev; return;
  end if;
  return query select 'invalid'::text, null::uuid, null::integer;
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range or foreign_key_violation or unique_violation then
  return query select 'invalid'::text, null::uuid, null::integer;
end;
$$;

-- The stored request is made from the form, the case and the answers: the same submit twice is one check, and an answer corrected
-- after a lost reply is a second check, which is then the latest.
create function public.insurance_record_check(p_studio_id uuid, p_case_id uuid, p_request_id uuid, p_data jsonb) returns table (result text, id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare v_case public.insurance_cases%rowtype; v_id uuid; v_actor uuid; v_request uuid := md5(p_request_id::text || p_case_id::text || p_data::text)::uuid;
begin
  if public.insurance_role(p_studio_id) is null then return query select 'not_authorized'::text, null::uuid; return; end if;
  v_actor := public.session_actor_practitioner(p_studio_id);
  select * into v_case from public.insurance_cases c where c.id = p_case_id and c.studio_id = p_studio_id;
  if not found then return query select 'not_found'::text, null::uuid; return; end if;
  if p_request_id is null or jsonb_typeof(p_data) is distinct from 'object' or coalesce((p_data->>'checked_at')::timestamptz, now()) > now() + interval '5 minutes' then
    return query select 'invalid'::text, null::uuid; return;
  end if;
  insert into public.insurance_checks as k (studio_id, client_id, case_id, result, treatment, checked_at, next_check_on, details, source, recorded_by, request_id)
  values (p_studio_id, v_case.client_id, v_case.id, p_data->>'result', coalesce(p_data->>'treatment', 'not_stated'), coalesce((p_data->>'checked_at')::timestamptz, now()),
          public.insurance_day(p_data, 'next_check_on'), coalesce(p_data->'details', '{}'), case when p_data->>'simulated' = 'true' then 'simulated' else 'manual' end, v_actor, v_request)
  on conflict (studio_id, request_id) do nothing returning k.id into v_id;
  if v_id is null then select k.id into v_id from public.insurance_checks k where k.studio_id = p_studio_id and k.request_id = v_request; end if;
  return query select case when v_id is null then 'invalid' else 'saved' end::text, v_id;
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  return query select 'invalid'::text, null::uuid;
end;
$$;

-- Which insurance one visit uses. The appointment's own row is not touched, so booking, moving and cancelling stay as they are:
-- a cancelled visit simply stops counting against an approval, and a moved one keeps its place.
create function public.insurance_set_visit(p_studio_id uuid, p_appointment_id uuid, p_revision integer, p_data jsonb) returns table (result text, revision integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare v_client uuid; v_rev integer; v_case public.insurance_cases%rowtype; v_self boolean := p_data->>'coverage' = 'self_pay';
begin
  if public.insurance_role(p_studio_id) is null then return query select 'not_authorized'::text, null::integer; return; end if;
  select a.client_id into v_client from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if v_client is null then return query select 'not_found'::text, null::integer; return; end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance:' || p_studio_id::text, 0));
  select v.revision into v_rev from public.insurance_visits v where v.appointment_id = p_appointment_id and v.client_id = v_client;
  if coalesce(v_rev, 0) <> coalesce(p_revision, 0) then return query select 'changed'::text, v_rev; return; end if;
  if public.insurance_visit_locked(p_appointment_id) then
    return query select 'claim_exists'::text, v_rev; return;
  end if;
  if not v_self then
    select * into v_case from public.insurance_cases c where c.id = (p_data->>'case_id')::uuid and c.studio_id = p_studio_id and c.client_id = v_client;
    if not found then return query select 'not_found'::text, v_rev; return; end if;
  end if;
  insert into public.insurance_visits as v (appointment_id, studio_id, client_id, coverage, case_id, case_revision, second_case_id, authorization_id, uses, chosen)
  values (p_appointment_id, p_studio_id, v_client, case when v_self then 'self_pay' else 'insurance' end, v_case.id, v_case.revision,
          case when not v_self then nullif(p_data->>'second_case_id', '')::uuid end, case when not v_self then nullif(p_data->>'authorization_id', '')::uuid end, public.insurance_whole(p_data, 'uses'), true)
  on conflict (appointment_id) do update set client_id = excluded.client_id, chosen = true, coverage = excluded.coverage, case_id = excluded.case_id, case_revision = excluded.case_revision,
    second_case_id = excluded.second_case_id, authorization_id = excluded.authorization_id, uses = excluded.uses
  returning v.revision into v_rev;
  return query select 'saved'::text, v_rev;
exception when check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range or foreign_key_violation then
  return query select 'invalid'::text, null::integer;
end;
$$;

-- Files. The row comes first; storage accepts exactly the path that row names, once, and shows it only while it is ready.
create function public.insurance_document_start(p_studio_id uuid, p_id uuid, p_data jsonb) returns table (result text, path text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare v_path text := p_studio_id::text || '/' || p_id::text;
begin
  if public.insurance_role(p_studio_id) is null then return query select 'not_authorized'::text, null::text; return; end if;
  if exists (select 1 from public.insurance_documents d where d.id = p_id) then
    -- The same file sent again, perhaps under another type after the first try failed.
    update public.insurance_documents d set client_id = (p_data->>'client_id')::uuid, case_id = nullif(p_data->>'case_id', '')::uuid, authorization_id = nullif(p_data->>'authorization_id', '')::uuid,
           kind = p_data->>'kind', file_name = btrim(p_data->>'file_name'), media_type = p_data->>'media_type', size_bytes = public.insurance_whole(p_data, 'size_bytes'), expires_on = public.insurance_day(p_data, 'expires_on')
     where d.id = p_id and d.studio_id = p_studio_id and d.state = 'uploading';
    return query select case when d.state = 'uploading' then 'started' else 'invalid' end::text, d.storage_path
      from public.insurance_documents d where d.id = p_id and d.studio_id = p_studio_id; return;
  end if;
  insert into public.insurance_documents (id, studio_id, client_id, case_id, authorization_id, kind, file_name, media_type, size_bytes, storage_path, expires_on)
  values (p_id, p_studio_id, (p_data->>'client_id')::uuid, nullif(p_data->>'case_id', '')::uuid, nullif(p_data->>'authorization_id', '')::uuid, p_data->>'kind',
          btrim(p_data->>'file_name'), p_data->>'media_type', public.insurance_whole(p_data, 'size_bytes'), v_path, public.insurance_day(p_data, 'expires_on'));
  return query select 'started'::text, v_path;
exception when check_violation or not_null_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range or foreign_key_violation then
  return query select 'invalid'::text, null::text;
end;
$$;
-- Server only: the app has read the stored bytes and knows their real type, size and fingerprint.
create function public.insurance_document_ready(p_studio_id uuid, p_id uuid, p_media_type text, p_size integer, p_sha256 text) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  update public.insurance_documents d set state = 'ready', media_type = p_media_type, size_bytes = p_size, sha256 = p_sha256
   where d.id = p_id and d.studio_id = p_studio_id and d.state = 'uploading';
  if found then return 'saved'; end if;
  return case when exists (select 1 from public.insurance_documents d where d.id = p_id and d.studio_id = p_studio_id and d.state = 'ready' and d.sha256 = p_sha256) then 'saved' else 'not_found' end;
exception when check_violation then return 'invalid';
end;
$$;
create function public.insurance_document_remove(p_studio_id uuid, p_id uuid, p_reason text) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if public.insurance_role(p_studio_id) is distinct from 'owner' then return 'not_authorized'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 300 then return 'invalid'; end if;
  -- The file itself is kept with the studio's records; no screen or link can reach it any more.
  update public.insurance_documents d set state = 'removed', removed_reason = btrim(p_reason) where d.id = p_id and d.studio_id = p_studio_id and d.state = 'ready';
  return case when found then 'saved' else 'not_found' end;
end;
$$;
-- Notes that a file was opened or a list exported, before the app hands it over.
create function public.insurance_note_use(p_studio_id uuid, p_subject text, p_id uuid, p_action text) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_client uuid; v_role text := public.insurance_role(p_studio_id);
begin
  if v_role is null or p_action not in ('opened', 'exported') then return 'not_authorized'; end if;
  if p_subject = 'insurance_documents' then
    select d.client_id into v_client from public.insurance_documents d where d.id = p_id and d.studio_id = p_studio_id and d.state = 'ready';
    if not found then return 'not_found'; end if;
  elsif p_subject = 'insurance_superbill' and v_role = 'owner' then
    select c.id into v_client from public.clients c where c.id = p_id and c.studio_id = p_studio_id;
    if not found then return 'not_found'; end if;
  elsif p_subject <> 'insurance_export' or v_role <> 'owner' then return 'not_authorized';
  end if;
  insert into public.insurance_history (studio_id, subject, subject_id, client_id, action, actor_id)
  values (p_studio_id, p_subject, p_id, v_client, p_action, public.session_actor_practitioner(p_studio_id));
  return 'saved';
end;
$$;
create function public.insurance_file_allowed(p_path text, p_state text) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select exists (select 1 from public.insurance_documents d where d.storage_path = p_path and d.state = p_state and public.insurance_role(d.studio_id) is not null)
$$;
do $$
begin
  -- The storage schema is absent in the local isolation harness.
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('insurance-documents', 'insurance-documents', false, 10485760, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
    on conflict (id) do nothing;
    if not exists (select 1 from storage.buckets b where b.id = 'insurance-documents' and b.public is false and b.file_size_limit = 10485760) then
      raise exception '0670: the insurance-documents bucket is not private or has another limit' using errcode = '23514';
    end if;
    execute $p$create policy insurance_documents_file_read on storage.objects for select to authenticated using (bucket_id = 'insurance-documents' and public.insurance_file_allowed(name, 'ready'))$p$;
    execute $p$create policy insurance_documents_file_write on storage.objects for insert to authenticated with check (bucket_id = 'insurance-documents' and public.insurance_file_allowed(name, 'uploading'))$p$;
  end if;
end;
$$;

-- How much of an approval is used by finished visits and held by booked ones. Each visit counts once: it has one row, or its default.
-- before: used and held by visits earlier than p_at. own: what p_visit_id itself uses, or null when nobody has said how many units.
-- Together they say which booking runs past the approval.
create function public.insurance_approval_use(p_studio_id uuid, p_authorization_id uuid, p_at timestamptz, p_visit_id uuid) returns table (used integer, booked integer, before integer, own integer)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  with z as (select * from public.insurance_authorizations a where a.id = p_authorization_id and a.studio_id = p_studio_id),
  v as (
    select a.id, a.status, a.starts_at, coalesce(iv.uses, case z.unit when 'visits' then 1 when 'minutes' then
             coalesce(case when a.status = 'completed' then (select sum(sb.minutes_performed)::integer from public.sessions se join public.session_blocks sb on sb.session_id = se.id and sb.deleted_at is null
                          where se.studio_id = p_studio_id and se.appointment_id = a.id and se.deleted_at is null and se.record_status <> 'void') end,
                      (extract(epoch from a.ends_at - a.starts_at) / 60)::integer) end) as uses
      from z join public.appointments a on a.studio_id = p_studio_id and a.client_id = z.client_id and a.status in ('confirmed', 'completed')
      join public.studios st on st.id = p_studio_id
      left join lateral (select * from public.insurance_visit_row(a.id)) iv on true
     where case when iv.appointment_id is not null then iv.authorization_id = z.id else z.archived_at is null
              and public.insurance_authorization_default(p_studio_id, public.insurance_visit_default(p_studio_id, z.client_id, (a.starts_at at time zone coalesce(st.timezone, 'America/Toronto'))::date, 'primary'),
                    (a.starts_at at time zone coalesce(st.timezone, 'America/Toronto'))::date) = z.id end
  )
  select coalesce(sum(uses) filter (where status = 'completed'), 0)::integer, coalesce(sum(uses) filter (where status = 'confirmed'), 0)::integer,
         coalesce(sum(uses) filter (where starts_at < p_at), 0)::integer, max(uses) filter (where id = p_visit_id) from v
$$;

-- Everything the screens need to say how a visit stands, in one read. Statuses are worked out in lib/insurance/status.ts,
-- never stored. No member number, diagnosis or amount leaves here.
create function public.insurance_visit_facts(p_studio_id uuid, p_from date, p_to date, p_client_id uuid default null, p_appointment_id uuid default null) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
with cfg as (
  select s.studio_id, coalesce(st.timezone, 'America/Toronto') as tz, s.track_approvals, s.check_every_days
    from public.insurance_settings s join public.studios st on st.id = s.studio_id
   where s.studio_id = p_studio_id and public.insurance_role(p_studio_id) is not null
), base as (
  select a.id, a.client_id, a.practitioner_id, a.service_id, a.status, a.starts_at, (a.starts_at at time zone cfg.tz)::date as on_day,
         (extract(epoch from a.ends_at - a.starts_at) / 60)::integer as booked_minutes, cfg.track_approvals, cfg.check_every_days, (now() at time zone cfg.tz)::date as today
    from public.appointments a cross join cfg
   where a.studio_id = p_studio_id and (p_client_id is null or a.client_id = p_client_id) and (p_appointment_id is null or a.id = p_appointment_id)
     and a.client_id is not null
     and a.starts_at >= (p_from::timestamp at time zone cfg.tz) and a.starts_at < ((p_to + 1)::timestamp at time zone cfg.tz)
), used as (
  select b.*, case when v.appointment_id = b.id then v.revision end as visit_revision, v.coverage, v.uses, coalesce(v.second_case_id, case when v.appointment_id is null then public.insurance_visit_default(p_studio_id, b.client_id, b.on_day, 'secondary') end) as second_case_id,
         case when v.appointment_id is not null then v.case_id else public.insurance_visit_default(p_studio_id, b.client_id, b.on_day, 'primary') end as case_id,
         v.authorization_id as stated_authorization, v.appointment_id is not null as stated
    from base b left join lateral (select * from public.insurance_visit_row(b.id)) v on true
   where v.appointment_id is not null or exists (select 1 from public.insurance_cases c where c.studio_id = p_studio_id and c.client_id = b.client_id and c.archived_at is null)
), pick as (
  select u.*, case when u.stated then u.stated_authorization when u.case_id is not null then public.insurance_authorization_default(p_studio_id, u.case_id, u.on_day) end as authorization_id from used u
)
select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'client_id', p.client_id, 'practitioner_id', p.practitioner_id, 'service_id', p.service_id, 'status', p.status, 'on', p.on_day, 'today', p.today,
    'at', to_char(p.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'booked_minutes', p.booked_minutes, 'chart', ch.chart,
    'track_approvals', p.track_approvals, 'check_every_days', p.check_every_days,
    'revision', p.visit_revision, 'coverage', coalesce(p.coverage, case when p.case_id is null then 'none' else 'insurance' end), 'uses', p.uses,
    'case', case when c.id is not null then jsonb_build_object('id', c.id, 'payer', py.name, 'payer_id', c.payer_id, 'starts_on', c.starts_on, 'ends_on', c.ends_on, 'archived', c.archived_at is not null,
              'member', c.details ? 'member_id', 'diagnosis', jsonb_array_length(c.diagnoses) > 0) end,
    'second_case_id', p.second_case_id,
    'approval', case when z.id is not null then jsonb_build_object('id', z.id, 'starts_on', z.starts_on, 'ends_on', z.ends_on, 'unit', z.unit, 'approved', z.approved, 'used', z.used_before + n.used, 'booked', n.booked, 'before', z.used_before + n.before, 'own', n.own,
              'letter', exists (select 1 from public.insurance_documents d where d.studio_id = p_studio_id and d.authorization_id = z.id and d.state = 'ready')) end,
    'check', (select jsonb_build_object('result', k.result, 'treatment', k.treatment, 'on', (k.checked_at at time zone (select tz from cfg))::date, 'next_check_on', k.next_check_on, 'source', k.source)
                from public.insurance_checks k where k.studio_id = p_studio_id and k.case_id = c.id 
                 -- A finished visit is judged by the last answer of its day, or the first one after it.
                 order by case when p.status = 'completed' and (k.checked_at at time zone (select tz from cfg))::date > p.on_day then 1 else 0 end,
                          case when p.status = 'completed' and (k.checked_at at time zone (select tz from cfg))::date > p.on_day then k.checked_at end, k.checked_at desc, k.recorded_at desc limit 1)
  ) order by p.starts_at, p.id), '[]'::jsonb)
  from pick p
  left join public.insurance_cases c on c.id = p.case_id
  left join public.insurance_payers py on py.id = c.payer_id
  left join public.insurance_authorizations z on z.id = p.authorization_id
  left join lateral (
    select jsonb_build_object('minutes', sum(x.minutes), 'done', bool_and(x.done), 'missing_minutes', bool_or(x.missing)) as chart
      from (select se.chart_completed_at is not null as done, coalesce(sum(sb.minutes_performed), 0) as minutes, bool_or(coalesce(sb.minutes_performed, 0) < 1) or count(sb.id) = 0 as missing
              from public.sessions se left join public.session_blocks sb on sb.session_id = se.id and sb.studio_id = se.studio_id and sb.deleted_at is null
             where se.studio_id = p_studio_id and se.appointment_id = p.id and se.deleted_at is null and se.record_status <> 'void' group by se.id) x
    having count(*) > 0) ch on true
  left join lateral (select * from public.insurance_approval_use(p_studio_id, z.id, p.starts_at, p.id)) n on z.id is not null
$$;
revoke execute on function public.insurance_texts_valid(jsonb, text[]), public.insurance_codes_valid(jsonb, boolean), public.insurance_keep_history(), public.insurance_next_version(), public.insurance_never_changes(),
  public.insurance_offered(uuid), public.insurance_role(uuid), public.insurance_access(uuid), public.insurance_visit_default(uuid, uuid, date, text), public.insurance_authorization_default(uuid, uuid, date),
  public.insurance_keep_visits(uuid, uuid, uuid), public.insurance_match_approval(uuid, uuid), public.insurance_local_day(uuid, timestamptz), public.insurance_day(jsonb, text), public.insurance_whole(jsonb, text), public.insurance_save(uuid, text, uuid, integer, jsonb),
  public.insurance_record_check(uuid, uuid, uuid, jsonb), public.insurance_set_visit(uuid, uuid, integer, jsonb), public.insurance_visit_locked(uuid),
  public.insurance_document_start(uuid, uuid, jsonb), public.insurance_document_ready(uuid, uuid, text, integer, text), public.insurance_document_remove(uuid, uuid, text),
  public.insurance_note_use(uuid, text, uuid, text), public.insurance_file_allowed(text, text), public.insurance_visit_facts(uuid, date, date, uuid, uuid), public.insurance_visit_row(uuid),
  public.insurance_approval_use(uuid, uuid, timestamptz, uuid) from public, anon, authenticated, service_role;
grant execute on function public.insurance_offered(uuid), public.insurance_role(uuid), public.insurance_access(uuid), public.insurance_save(uuid, text, uuid, integer, jsonb), public.insurance_record_check(uuid, uuid, uuid, jsonb),
  public.insurance_set_visit(uuid, uuid, integer, jsonb), public.insurance_document_start(uuid, uuid, jsonb), public.insurance_document_remove(uuid, uuid, text),
  public.insurance_note_use(uuid, text, uuid, text), public.insurance_file_allowed(text, text), public.insurance_visit_facts(uuid, date, date, uuid, uuid) to authenticated;
grant execute on function public.insurance_document_ready(uuid, uuid, text, integer, text) to service_role;

commit;
