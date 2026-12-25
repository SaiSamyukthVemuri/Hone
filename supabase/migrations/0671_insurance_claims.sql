-- ORDER: apply this BEFORE the application change ships
-- 0671: INSURANCE, step 2: claims, what insurers pay, and the month-end list
--
-- HON-64. Needs 0622 and 0670. Hone prepares and records. It never sends a claim and never charges a client here.
--
-- NO SECOND PAYMENT LEDGER. What an insurer pays for a visit is an ordinary recorded payment on that visit's own bill
-- (visit_external_payments, method paid_other_external), so Statements, Books, Analytics and Commissions already count it, once.
-- An agreed write-off lowers the bill the way every bill is lowered: a new version (visit_bill_supersede, 0461).
-- Money taken back by an insurer is a refund of that payment (payment_refunds), and the visit owes it again. The rows here only say which claim it was for.
--
--   insurance_claims         one claim for one visit and one insurance. The details are frozen in snapshot. A correction is a
--                            new version that names the one it replaces
--   insurance_claim_events   everything that happened to a claim. Append-only
--   insurance_payments       one answer from an insurer about one claim: paid, written off, left to the client
--   insurance_batches        a month-end list, and when the owner sent it outside Hone
--
-- MONEY RULES
--   * a claim, a submission and an expected amount are never money received
--   * the same payment reference is recorded once per claim
--   * an insurer payment above what the visit still owes is kept as credit to look at. It is not income
--   * what nobody has answered for stays unassigned. It never becomes the client's bill by itself
-- Only the owner reads or writes any of this. Amounts are in the visit bill's currency.
begin;
set local lock_timeout = '5s';

do $$
declare v_def text;
begin
  if to_regprocedure('public.insurance_role(uuid)') is null or to_regprocedure('public.visit_takes_bill_payments(uuid,uuid)') is null then
    raise exception '0671: apply 0622 and 0670 first' using errcode = 'check_violation';
  end if;
  -- The bill of an insured visit opens without the split_payments switch, exactly as 0622 opened it for a balance.
  v_def := pg_get_functiondef('public.ensure_visit_bill(uuid,uuid,integer,text,boolean)'::regprocedure);
  if (length(v_def) - length(replace(v_def, 'not public.platform_rollout_enabled_for(''split_payments'', p_studio_id)', ''))) <> length('not public.platform_rollout_enabled_for(''split_payments'', p_studio_id)') then
    raise exception '0671: ensure_visit_bill is not the version this file was written for' using errcode = 'check_violation';
  end if;
  execute replace(v_def, 'not public.platform_rollout_enabled_for(''split_payments'', p_studio_id)', 'not public.visit_takes_bill_payments(p_studio_id, p_appointment_id)');
end;
$$;

create table public.insurance_batches (
  id            uuid primary key default gen_random_uuid(),
  studio_id     uuid not null references public.studios (id) on delete cascade,
  from_day      date not null,
  to_day        date not null,
  payer_id      uuid,
  created_by    uuid not null,
  created_at    timestamptz not null default now(),
  submitted_on  date,
  submitted_by  text check (submitted_by in ('office_ally', 'insurer_site', 'client', 'other')),
  reference     text check (reference is null or char_length(btrim(reference)) between 1 and 120),
  constraint insurance_batches_days_check check (to_day >= from_day),
  constraint insurance_batches_id_studio_key unique (id, studio_id),
  constraint insurance_batches_payer_fk foreign key (payer_id, studio_id) references public.insurance_payers (id, studio_id),
  constraint insurance_batches_actor_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id)
);
create table public.insurance_claims (
  id                uuid primary key default gen_random_uuid(),
  studio_id         uuid not null references public.studios (id) on delete cascade,
  appointment_id    uuid not null,
  client_id         uuid not null,
  case_id           uuid not null,
  payer_id          uuid not null,
  number            integer not null check (number > 0),
  version           integer not null default 1 check (version > 0),
  -- The first version. Payments and history belong to the whole line of versions.
  root_id           uuid not null,
  replaces_id       uuid,
  status            text not null default 'draft' check (status in ('draft', 'ready', 'submitted', 'pending', 'rejected', 'denied', 'answered', 'closed', 'corrected')),
  service_on        date not null,
  practitioner_id   uuid,
  -- [{"code","text","units","minutes"}] as the owner confirmed them.
  lines             jsonb not null default '[]'::jsonb,
  charge_minor      integer not null check (charge_minor between 0 and 200000),
  expected_minor    integer check (expected_minor between 0 and 200000),
  -- The client's share once the insurer has answered. Empty until somebody records it.
  client_minor      integer check (client_minor between 0 and 200000),
  money_currency    text not null check (money_currency in ('cad', 'usd')),
  snapshot          jsonb not null,
  missing           text[] not null default '{}',
  submitted_on      date,
  submitted_by      text check (submitted_by in ('office_ally', 'insurer_site', 'client', 'other')),
  reference         text check (reference is null or char_length(btrim(reference)) between 1 and 120),
  reason            text check (reason is null or char_length(btrim(reason)) between 1 and 500),
  batch_id          uuid,
  revision          integer not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint insurance_claims_ready_check check (status in ('draft', 'closed', 'corrected') or missing = '{}'),
  constraint insurance_claims_submitted_check check (status in ('draft', 'ready', 'closed', 'corrected') or submitted_on is not null),
  constraint insurance_claims_refused_check check (status not in ('rejected', 'denied') or reason is not null),
  constraint insurance_claims_expected_check check (expected_minor is null or expected_minor <= charge_minor),
  constraint insurance_claims_id_studio_key unique (id, studio_id),
  constraint insurance_claims_number_key unique (studio_id, number, version),
  constraint insurance_claims_replaces_key unique (replaces_id),
  constraint insurance_claims_visit_fk foreign key (appointment_id, studio_id) references public.appointments (id, studio_id),
  constraint insurance_claims_case_fk foreign key (case_id, client_id, studio_id) references public.insurance_cases (id, client_id, studio_id),
  constraint insurance_claims_payer_fk foreign key (payer_id, studio_id) references public.insurance_payers (id, studio_id),
  constraint insurance_claims_practitioner_fk foreign key (practitioner_id, studio_id) references public.practitioners (id, studio_id),
  constraint insurance_claims_root_fk foreign key (root_id, studio_id) references public.insurance_claims (id, studio_id) deferrable initially deferred,
  constraint insurance_claims_replaces_fk foreign key (replaces_id, studio_id) references public.insurance_claims (id, studio_id),
  constraint insurance_claims_batch_fk foreign key (batch_id, studio_id) references public.insurance_batches (id, studio_id)
);
-- One live claim per visit and insurance. Preparing it twice finds the first.
create unique index insurance_claims_one_live on public.insurance_claims (studio_id, appointment_id, case_id) where status <> 'corrected';
create index insurance_claims_service_idx on public.insurance_claims (studio_id, service_on);
create index insurance_claims_client_idx on public.insurance_claims (studio_id, client_id);

create table public.insurance_claim_events (
  id          bigint generated always as identity primary key,
  studio_id   uuid not null references public.studios (id) on delete cascade,
  claim_id    uuid not null,
  root_id     uuid not null,
  action      text not null check (action in ('prepared', 'edited', 'ready', 'submitted', 'pending', 'rejected', 'denied', 'answered', 'payment_reversed', 'client_share', 'written_off', 'credit_reviewed', 'corrected', 'closed', 'reopened')),
  status      text not null,
  detail      jsonb not null default '{}'::jsonb,
  source      text not null default 'manual' check (source in ('manual', 'simulated')),
  actor_id    uuid not null,
  request_id  uuid not null,
  created_at  timestamptz not null default now(),
  constraint insurance_claim_events_request_key unique (studio_id, request_id, claim_id),
  constraint insurance_claim_events_claim_fk foreign key (claim_id, studio_id) references public.insurance_claims (id, studio_id),
  constraint insurance_claim_events_actor_fk foreign key (actor_id, studio_id) references public.practitioners (id, studio_id)
);
create index insurance_claim_events_root_idx on public.insurance_claim_events (studio_id, root_id, id);

create table public.insurance_payments (
  id                   uuid primary key default gen_random_uuid(),
  studio_id            uuid not null references public.studios (id) on delete cascade,
  claim_id             uuid not null,
  root_id              uuid not null,
  payer_id             uuid not null,
  appointment_id       uuid not null,
  reference            text not null check (char_length(btrim(reference)) between 1 and 120),
  received_on          date not null,
  -- What the insurer sent for this claim; what of it settled the visit; what is above what was owed.
  paid_minor           integer not null check (paid_minor between 0 and 200000),
  posted_minor         integer not null check (posted_minor between 0 and 200000),
  credit_minor         integer not null check (credit_minor >= 0),
  written_off_minor    integer not null default 0 check (written_off_minor between 0 and 200000),
  external_payment_id  uuid unique,
  recorded_by          uuid not null,
  recorded_at          timestamptz not null default now(),
  -- Undone: the money went back, or the entry was wrong. Kept, never deleted.
  reversed_at          timestamptz,
  reverse_reason       text check (reverse_reason is null or char_length(btrim(reverse_reason)) between 1 and 500),
  credit_reviewed_at   timestamptz,
  credit_note          text check (credit_note is null or char_length(btrim(credit_note)) between 1 and 500),
  constraint insurance_payments_sum_check check (paid_minor = posted_minor + credit_minor and (posted_minor > 0) = (external_payment_id is not null)),
  constraint insurance_payments_some_check check (paid_minor > 0 or written_off_minor > 0),
  constraint insurance_payments_reversed_check check ((reversed_at is null) = (reverse_reason is null)),
  constraint insurance_payments_credit_check check ((credit_reviewed_at is null) = (credit_note is null) and (credit_note is null or credit_minor > 0)),
  constraint insurance_payments_claim_fk foreign key (claim_id, studio_id) references public.insurance_claims (id, studio_id),
  constraint insurance_payments_visit_fk foreign key (appointment_id, studio_id) references public.appointments (id, studio_id),
  constraint insurance_payments_external_fk foreign key (external_payment_id, studio_id) references public.visit_external_payments (id, studio_id),
  constraint insurance_payments_payer_fk foreign key (payer_id, studio_id) references public.insurance_payers (id, studio_id),
  constraint insurance_payments_actor_fk foreign key (recorded_by, studio_id) references public.practitioners (id, studio_id)
);
-- The same payment notice for the same claim is recorded once, however often it arrives.
create unique index insurance_payments_once on public.insurance_payments (studio_id, root_id, payer_id, lower(btrim(reference))) where reversed_at is null;
create index insurance_payments_visit_idx on public.insurance_payments (studio_id, appointment_id);

create trigger insurance_claims_version before update on public.insurance_claims for each row execute function public.insurance_next_version();
create trigger insurance_claims_history after insert or update on public.insurance_claims for each row execute function public.insurance_keep_history();
create trigger insurance_claim_events_fixed before update on public.insurance_claim_events for each row execute function public.insurance_never_changes();
create function public.insurance_money_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
declare v_may text[] := case tg_table_name when 'insurance_batches' then array['submitted_on', 'submitted_by', 'reference'] else array['reversed_at', 'reverse_reason', 'credit_reviewed_at', 'credit_note'] end;
begin
  if to_jsonb(new) - v_may is distinct from to_jsonb(old) - v_may or (tg_table_name = 'insurance_batches' and old.studio_id is not null and to_jsonb(old)->>'submitted_on' is not null)
     or (tg_table_name = 'insurance_payments' and to_jsonb(old)->>'reversed_at' is not null) then
    raise exception '%: a recorded amount is never edited', tg_table_name using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger insurance_payments_fixed before update on public.insurance_payments for each row execute function public.insurance_money_guard();
create trigger insurance_batches_fixed before update on public.insurance_batches for each row execute function public.insurance_money_guard();
do $$
declare t text;
begin
  foreach t in array array['insurance_batches', 'insurance_claims', 'insurance_claim_events', 'insurance_payments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.insurance_role(studio_id) = ''owner'')', t || '_read', t);
  end loop;
end;
$$;
revoke all on sequence public.insurance_claim_events_id_seq from public, anon, authenticated, service_role;

-- A visit on a claim keeps its insurance; correct or close the claim to change it.
create or replace function public.insurance_visit_locked(p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$ select exists (select 1 from public.insurance_claims c where c.appointment_id = p_appointment_id and c.status not in ('corrected', 'closed')) $$;

-- Whether insurance is meant to answer for this visit: what was chosen for it, or else the client's current primary insurance.
create function public.insurance_covers(p_studio_id uuid, p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from public.appointments a join public.studios st on st.id = a.studio_id
      join public.insurance_settings s on s.studio_id = a.studio_id and s.enabled and public.platform_rollout_enabled_for('insurance', a.studio_id)
      left join lateral (select * from public.insurance_visit_row(a.id)) v on true
     where a.id = p_appointment_id and a.studio_id = p_studio_id
       and case when v.appointment_id is not null then v.coverage = 'insurance'
                else public.insurance_visit_default(a.studio_id, a.client_id, (a.starts_at at time zone coalesce(st.timezone, 'America/Toronto'))::date, 'primary') is not null end)
$$;
-- 0622, and an insured visit. A bill that was opened for one keeps working after insurance is turned off.
create or replace function public.visit_takes_bill_payments(p_studio_id uuid, p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select public.platform_rollout_enabled_for('split_payments', p_studio_id)
      or exists (select 1 from public.visit_bills b
                  where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null
                    and (b.opening_settlement_id is not null or exists (select 1 from public.insurance_visits v where v.appointment_id = b.appointment_id and v.coverage = 'insurance')))
      or public.insurance_covers(p_studio_id, p_appointment_id);
$$;
-- The bill of an insured visit writes down which insurance it was opened for.
create function public.insurance_bill_opened() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$ begin
  if public.insurance_covers(new.studio_id, new.appointment_id) then
    perform public.insurance_keep_visits(new.studio_id, (select a.client_id from public.appointments a where a.id = new.appointment_id), new.appointment_id);
  end if;
  return null;
end; $$;
create trigger visit_bills_keep_insurance after insert on public.visit_bills for each row when (new.supersedes_id is null) execute function public.insurance_bill_opened();

-- The facts a claim is built from, copied on the day. Codes and units come only from what the owner confirmed.
create function public.insurance_claim_facts(p_studio_id uuid, p_appointment_id uuid, p_case_id uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
    'visit', jsonb_build_object('on', (a.starts_at at time zone tz.name)::date, 'starts', to_char(a.starts_at at time zone tz.name, 'HH24:MI'), 'ends', to_char(a.ends_at at time zone tz.name, 'HH24:MI'), 'service', sv.name, 'service_id', a.service_id),
    'chart', (select jsonb_build_object('minutes', sum(b.minutes_performed), 'areas', (select jsonb_agg(distinct r.area) from public.session_block_areas r join public.session_blocks rb on rb.id = r.session_block_id join public.sessions rs on rs.id = rb.session_id
                       where rs.studio_id = p_studio_id and rs.appointment_id = a.id and rs.deleted_at is null and rb.deleted_at is null and rs.record_status <> 'void'), 'done', bool_and(se.chart_completed_at is not null))
                from public.sessions se left join public.session_blocks b on b.session_id = se.id and b.studio_id = se.studio_id and b.deleted_at is null
               where se.studio_id = p_studio_id and se.appointment_id = a.id and se.deleted_at is null and se.record_status <> 'void'),
    'client', jsonb_build_object('name', coalesce(nullif(btrim(concat_ws(' ', li.legal_given_name, li.legal_middle_name, li.legal_family_name)), ''), c.name), 'birth_date', c.date_of_birth, 'address', nullif(btrim(c.address), ''), 'phone', c.phone),
    'payer', jsonb_build_object('name', py.name) || py.details,
    'insurance', k.details - 'notes' || jsonb_build_object('rank', k.rank, 'starts_on', k.starts_on, 'ends_on', k.ends_on),
    'diagnoses', k.diagnoses,
    'approval', (select jsonb_build_object('number', z.number, 'starts_on', z.starts_on, 'ends_on', z.ends_on) from public.insurance_visits v join public.insurance_authorizations z on z.id = v.authorization_id where v.appointment_id = a.id and z.case_id = k.id),
    'practice', s.practice,
    'practitioner', jsonb_build_object('id', p.id, 'name', p.display_name) || coalesce(ip.details, '{}'),
    'country', j.payment_country)
    from public.appointments a
    join public.studios st on st.id = a.studio_id
    cross join lateral (select coalesce(st.timezone, 'America/Toronto') as name) tz
    join public.clients c on c.id = a.client_id
    join public.insurance_cases k on k.id = p_case_id and k.client_id = a.client_id and k.studio_id = a.studio_id
    join public.insurance_payers py on py.id = k.payer_id
    join public.insurance_settings s on s.studio_id = a.studio_id
    left join public.studio_payment_jurisdictions j on j.studio_id = a.studio_id
    left join public.client_legal_identities li on li.client_id = c.id
    left join public.services sv on sv.id = a.service_id
    left join lateral (select coalesce(se.performed_by_practitioner_id, se.practitioner_id) as who from public.sessions se
                        where se.studio_id = a.studio_id and se.appointment_id = a.id and se.deleted_at is null and se.record_status <> 'void' order by se.started_at limit 1) w on true
    left join public.practitioners p on p.id = coalesce(w.who, a.practitioner_id)
    left join public.insurance_practitioners ip on ip.practitioner_id = p.id and ip.studio_id = a.studio_id
   where a.id = p_appointment_id and a.studio_id = p_studio_id
$$;
-- What still has to be filled in before a claim can go. US-only details are asked of US studios only.
create function public.insurance_claim_missing(p jsonb, p_lines jsonb, p_charge integer) returns text[]
language sql immutable set search_path = pg_catalog, pg_temp
as $$
  select coalesce(array_agg(x.k order by x.n), '{}') from (values
    (1, 'chart', coalesce((p->'chart'->>'done')::boolean, false)),
    (2, 'member_id', p->'insurance' ? 'member_id'),
    (3, 'birth_date', p->'client'->>'birth_date' is not null),
    (4, 'address', p->'client'->>'address' is not null),
    (5, 'diagnosis', jsonb_array_length(p->'diagnoses') > 0),
    (6, 'codes', jsonb_array_length(p_lines) > 0 and not exists (select 1 from jsonb_array_elements(p_lines) l where not (l ? 'code') or coalesce((l->>'units')::integer, 0) < 1)),
    (7, 'charge', p_charge > 0),
    (8, 'practice_name', p->'practice' ? 'business_name'),
    (9, 'practice_address', p->'practice' ? 'address'),
    (10, 'practice_numbers', p->>'country' is distinct from 'US' or (p->'practice' ? 'npi' and p->'practice' ? 'tax_id')),
    (11, 'practitioner_numbers', case when p->>'country' = 'US' then p->'practitioner' ? 'npi' else p->'practitioner' ? 'licence' end)
  ) x(n, k, ok) where not x.ok
$$;
create function public.insurance_lines_valid(p jsonb) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp
as $$
  select case when jsonb_typeof(p) is distinct from 'array' then false when jsonb_array_length(p) > 12 then false else not exists (
    select 1 from jsonb_array_elements(p) l where jsonb_typeof(l) <> 'object' or exists (select 1 from jsonb_object_keys(l) q where q not in ('code', 'text', 'units'))
      or char_length(coalesce(l->>'code', '')) > 20 or char_length(coalesce(l->>'text', '')) > 200 or (l ? 'units' and (l->>'units') !~ '^[1-9][0-9]{0,2}$')) end
$$;

create function public.insurance_owner(p_studio_id uuid) returns uuid
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$ begin
  if public.insurance_role(p_studio_id) is distinct from 'owner' then return null; end if;
  return public.session_actor_practitioner(p_studio_id);
end; $$;

create function public.insurance_prepare_claim(p_studio_id uuid, p_appointment_id uuid, p_case_id uuid, p_request_id uuid, p_data jsonb) returns table (result text, claim_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare v_actor uuid := public.insurance_owner(p_studio_id); v_visit public.insurance_visits%rowtype; v_status text; v_client uuid; v_facts jsonb; v_id uuid := gen_random_uuid(); v_live uuid; v_lines jsonb := coalesce(p_data->'lines', '[]'); v_charge integer; v_missing text[];
begin
  if v_actor is null then return query select 'not_authorized'::text, null::uuid; return; end if;
  if p_request_id is null or not public.insurance_lines_valid(v_lines) then return query select 'invalid'::text, null::uuid; return; end if;
  select a.status, a.client_id into v_status, v_client from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then return query select 'not_found'::text, null::uuid; return; end if;
  if v_status <> 'completed' then return query select 'visit_not_finished'::text, null::uuid; return; end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance:' || p_studio_id::text, 0));
  perform public.insurance_keep_visits(p_studio_id, v_client, p_appointment_id);
  select * into v_visit from public.insurance_visits v where v.appointment_id = p_appointment_id;
  if not found or v_visit.coverage <> 'insurance' or p_case_id is null or (p_case_id <> v_visit.case_id and p_case_id is distinct from v_visit.second_case_id) then
    return query select 'self_pay_visit'::text, null::uuid; return;
  end if;
  select c.id into v_live from public.insurance_claims c where c.studio_id = p_studio_id and c.appointment_id = p_appointment_id and c.case_id = p_case_id and c.status <> 'corrected';
  if found then return query select 'saved'::text, v_live; return; end if;
  v_facts := public.insurance_claim_facts(p_studio_id, p_appointment_id, p_case_id);
  -- The charge is the visit's price. Another figure is the owner's own entry.
  v_charge := coalesce(public.insurance_whole(p_data, 'charge_minor'), public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id), 0);
  v_missing := public.insurance_claim_missing(v_facts, v_lines, v_charge);
  insert into public.insurance_claims (id, studio_id, appointment_id, client_id, case_id, payer_id, number, root_id, service_on, practitioner_id, lines, charge_minor, expected_minor, money_currency, snapshot, missing)
  select v_id, p_studio_id, p_appointment_id, v_client, k.id, k.payer_id, coalesce((select max(c.number) from public.insurance_claims c where c.studio_id = p_studio_id), 0) + 1, v_id, (v_facts->'visit'->>'on')::date,
         (v_facts->'practitioner'->>'id')::uuid, v_lines, v_charge, public.insurance_whole(p_data, 'expected_minor'), j.payment_currency, v_facts, v_missing
    from public.insurance_cases k join public.studio_payment_jurisdictions j on j.studio_id = p_studio_id where k.id = p_case_id;
  insert into public.insurance_claim_events (studio_id, claim_id, root_id, action, status, actor_id, request_id) values (p_studio_id, v_id, v_id, 'prepared', 'draft', v_actor, p_request_id);
  return query select 'saved'::text, v_id;
exception when check_violation or invalid_text_representation or numeric_value_out_of_range then
  return query select 'invalid'::text, null::uuid;
end;
$$;

-- One command moves a claim. p_revision is what the page showed; p_request_id makes a repeat harmless.
create function public.insurance_claim_act(p_studio_id uuid, p_claim_id uuid, p_revision integer, p_action text, p_request_id uuid, p_data jsonb default '{}') returns table (result text, claim_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare v_actor uuid := public.insurance_owner(p_studio_id); c public.insurance_claims%rowtype; v_next text; v_event text := p_action; v_facts jsonb; v_lines jsonb; v_charge integer; v_new uuid; v_reason text := nullif(btrim(p_data->>'reason'), '');
  v_from text[]; v_source text := case when p_data->>'simulated' = 'true' then 'simulated' else 'manual' end;
begin
  if v_actor is null then return query select 'not_authorized'::text, null::uuid; return; end if;
  if p_request_id is null then return query select 'invalid'::text, null::uuid; return; end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance:' || p_studio_id::text, 0));
  if exists (select 1 from public.insurance_claim_events e where e.studio_id = p_studio_id and e.request_id = p_request_id and e.claim_id = p_claim_id) then
    return query select 'saved'::text, coalesce((select n.id from public.insurance_claims n where n.replaces_id = p_claim_id), p_claim_id); return;
  end if;
  select * into c from public.insurance_claims x where x.id = p_claim_id and x.studio_id = p_studio_id for update;
  if not found then return query select 'not_found'::text, null::uuid; return; end if;
  if c.revision is distinct from p_revision then return query select 'changed'::text, null::uuid; return; end if;

  v_from := case p_action
    when 'edited' then array['draft', 'ready'] when 'ready' then array['draft'] when 'submitted' then array['ready'] when 'pending' then array['submitted']
    when 'rejected' then array['submitted', 'pending'] when 'denied' then array['submitted', 'pending', 'answered'] when 'corrected' then array['submitted', 'pending', 'rejected', 'denied', 'answered']
    when 'client_share' then array['denied', 'answered'] when 'closed' then array['draft', 'ready', 'submitted', 'pending', 'rejected', 'denied', 'answered'] when 'reopened' then array['closed'] end;
  if v_from is null then return query select 'invalid'::text, null::uuid; return; end if;
  if c.status <> all (v_from) then return query select 'wrong_step'::text, null::uuid; return; end if;
  if p_action in ('rejected', 'denied', 'corrected', 'closed') and v_reason is null then return query select 'reason_needed'::text, null::uuid; return; end if;

  if p_action in ('edited', 'corrected') then
    v_lines := coalesce(p_data->'lines', c.lines); v_charge := coalesce(public.insurance_whole(p_data, 'charge_minor'), c.charge_minor);
    if not public.insurance_lines_valid(v_lines) then return query select 'invalid'::text, null::uuid; return; end if;
    v_facts := public.insurance_claim_facts(p_studio_id, c.appointment_id, c.case_id);
  end if;
  if p_action = 'edited' then
    update public.insurance_claims x set lines = v_lines, charge_minor = v_charge, expected_minor = case when p_data ? 'expected_minor' then public.insurance_whole(p_data, 'expected_minor') else x.expected_minor end,
      snapshot = v_facts, missing = public.insurance_claim_missing(v_facts, v_lines, v_charge), status = 'draft' where x.id = c.id;
    v_next := 'draft';
  elsif p_action = 'corrected' then
    -- The sent version stays exactly as it was. The new one is a draft that names it.
    v_new := gen_random_uuid(); v_next := 'corrected';
    update public.insurance_claims x set status = 'corrected' where x.id = c.id;
    insert into public.insurance_claims (id, studio_id, appointment_id, client_id, case_id, payer_id, number, version, root_id, replaces_id, service_on, practitioner_id, lines, charge_minor, expected_minor, client_minor, money_currency, snapshot, missing, reason)
    values (v_new, p_studio_id, c.appointment_id, c.client_id, c.case_id, c.payer_id, c.number, c.version + 1, c.root_id, c.id, c.service_on, coalesce((v_facts->'practitioner'->>'id')::uuid, c.practitioner_id), v_lines, v_charge, least(c.expected_minor, v_charge), null, c.money_currency, v_facts,
            public.insurance_claim_missing(v_facts, v_lines, v_charge), v_reason);
    insert into public.insurance_claim_events (studio_id, claim_id, root_id, action, status, detail, actor_id, request_id) values (p_studio_id, v_new, c.root_id, 'prepared', 'draft', jsonb_build_object('version', c.version + 1), v_actor, p_request_id);
  elsif p_action = 'ready' then
    if c.missing <> '{}' then return query select 'incomplete'::text, null::uuid; return; end if;
    v_next := 'ready'; update public.insurance_claims x set status = v_next where x.id = c.id;
  elsif p_action = 'submitted' then
    if public.insurance_day(p_data, 'on') is null then return query select 'invalid'::text, null::uuid; return; end if;
    v_next := 'submitted'; update public.insurance_claims x set status = v_next, submitted_on = public.insurance_day(p_data, 'on'), submitted_by = p_data->>'by', reference = nullif(btrim(p_data->>'reference'), '') where x.id = c.id;
  elsif p_action = 'client_share' then
    v_next := c.status; update public.insurance_claims x set client_minor = public.insurance_whole(p_data, 'client_minor') where x.id = c.id;
  elsif p_action = 'reopened' then
    v_next := case when c.submitted_on is null then 'draft' when exists (select 1 from public.insurance_payments y where y.root_id = c.root_id and y.reversed_at is null) then 'answered' else 'submitted' end;
    update public.insurance_claims x set status = v_next, reason = null where x.id = c.id;
  else
    v_next := p_action; update public.insurance_claims x set status = v_next, reason = v_reason, reference = coalesce(nullif(btrim(p_data->>'reference'), ''), x.reference) where x.id = c.id;
  end if;
  insert into public.insurance_claim_events (studio_id, claim_id, root_id, action, status, detail, source, actor_id, request_id)
  values (p_studio_id, c.id, c.root_id, v_event, v_next, jsonb_strip_nulls(p_data - 'simulated'), v_source, v_actor, p_request_id);
  return query select 'saved'::text, coalesce(v_new, c.id);
exception when check_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
  return query select 'invalid'::text, null::uuid;
end;
$$;

-- The visit's own bill, opened through the commands that open every bill. null result means there is one.
create function public.insurance_open_bill(p_studio_id uuid, p_appointment_id uuid, p_livemode boolean) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare r record; s public.appointment_settlements%rowtype;
begin
  if exists (select 1 from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null) then return null; end if;
  select * into s from public.appointment_settlements t where t.studio_id = p_studio_id and t.appointment_id = p_appointment_id and t.superseded_at is null;
  if not found then
    select * into r from public.ensure_visit_bill(p_studio_id, p_appointment_id, null, null, p_livemode);
  elsif s.method in ('still_owes', 'waived') then return 'visit_marked_' || s.method;
  elsif coalesce(s.subtotal_cents, s.amount_cents) >= coalesce(s.quoted_amount_cents, 0) then return 'client_paid_in_full';
  else
    select * into r from public.ensure_visit_balance_bill(p_studio_id, p_appointment_id, 1, p_livemode);
    if r.result = 'balance_changed' then select * into r from public.ensure_visit_balance_bill(p_studio_id, p_appointment_id, r.total_cents, p_livemode); end if;
  end if;
  -- A card payment taken outside a bill settles the visit only when it covers the whole price.
  if r.result = 'card_payment_exists' and public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id) <= (
       select coalesce(sum(coalesce(a.subtotal_cents, a.amount_cents) - case when a.refund_status = 'succeeded' then coalesce(a.refund_amount_cents, a.amount_cents) else 0 end), 0)
         from public.payment_charge_attempts a left join public.sessions se on se.id = a.session_id and se.studio_id = a.studio_id
        where a.studio_id = p_studio_id and coalesce(a.appointment_id, se.appointment_id) = p_appointment_id and a.charge_reason = 'session_payment' and a.status = 'succeeded'
          and a.stripe_livemode is not distinct from p_livemode) then return 'client_paid_in_full'; end if;
  return case when r.result in ('created', 'exists') then null else r.result end;
end;
$$;
-- What an insurer decided about one claim. p_id is the form's own id: sending it twice records it once.
create function public.insurance_record_payment(p_studio_id uuid, p_claim_id uuid, p_id uuid, p_livemode boolean, p_data jsonb) returns table (result text, posted integer, credit integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
#variable_conflict use_column
declare v_actor uuid := public.insurance_owner(p_studio_id); c public.insurance_claims%rowtype; v_paid integer := public.insurance_whole(p_data, 'paid_minor'); v_off integer := coalesce(public.insurance_whole(p_data, 'written_off_minor'), 0);
  v_ref text := btrim(coalesce(p_data->>'reference', '')); v_room integer; v_post integer; v_ext uuid; v_bill public.visit_bills%rowtype; v_why text; v_old public.insurance_payments%rowtype;
begin
  if v_actor is null then return query select 'not_authorized'::text, null::integer, null::integer; return; end if;
  if p_id is null or v_paid is null or v_paid not between 0 and 200000 or v_off not between 0 and 200000 or v_paid + v_off = 0 or v_ref = '' or public.insurance_day(p_data, 'on') is null then
    return query select 'invalid'::text, null::integer, null::integer; return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance:' || p_studio_id::text, 0));
  select * into c from public.insurance_claims x where x.id = p_claim_id and x.studio_id = p_studio_id;
  if not found then return query select 'not_found'::text, null::integer, null::integer; return; end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(c.appointment_id));
  select * into v_old from public.insurance_payments y where y.id = p_id;
  if found then return query select case when v_old.root_id = c.root_id and v_old.paid_minor = v_paid then 'saved' else 'invalid' end::text, v_old.posted_minor, v_old.credit_minor; return; end if;
  if exists (select 1 from public.insurance_payments y where y.studio_id = p_studio_id and y.root_id = c.root_id and y.payer_id = c.payer_id and lower(btrim(y.reference)) = lower(v_ref) and y.reversed_at is null) then
    return query select 'already_recorded'::text, null::integer, null::integer; return;
  end if;
  if c.status not in ('submitted', 'pending', 'denied', 'answered') then return query select 'wrong_step'::text, null::integer, null::integer; return; end if;
  v_why := public.insurance_open_bill(p_studio_id, c.appointment_id, p_livemode);
  if v_why is not null and v_why <> 'client_paid_in_full' then return query select v_why, null::integer, null::integer; return; end if;
  v_room := case when v_why is null then coalesce((select p.outstanding_cents from public.visit_payment_position(p_studio_id, c.appointment_id) p), 0) else 0 end;
  if v_off > v_room then return query select 'written_off_too_much'::text, null::integer, null::integer; return; end if;
  if v_off > 0 then
    select * into v_bill from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = c.appointment_id and b.superseded_at is null;
    perform public.visit_bill_supersede(p_studio_id, c.appointment_id, v_bill.total_cents - v_off, 'Agreed insurance write-off, claim ' || c.number, v_actor);
  end if;
  v_post := least(v_paid, v_room - v_off);
  if v_post > 0 then
    v_ext := gen_random_uuid();
    insert into public.visit_external_payments (id, studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id, recorded_by_practitioner_id, confirmed_by_practitioner_id, note)
    select v_ext, p_studio_id, c.appointment_id, b.id, 'paid_other_external', v_post, b.currency, 'confirmed', p_id, v_actor, v_actor, 'Insurance payment, claim ' || c.number
      from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = c.appointment_id and b.superseded_at is null;
  end if;
  insert into public.insurance_payments (id, studio_id, claim_id, root_id, payer_id, appointment_id, reference, received_on, paid_minor, posted_minor, credit_minor, written_off_minor, external_payment_id, recorded_by)
  values (p_id, p_studio_id, c.id, c.root_id, c.payer_id, c.appointment_id, v_ref, public.insurance_day(p_data, 'on'), v_paid, v_post, v_paid - v_post, v_off, v_ext, v_actor);
  update public.insurance_claims x set status = 'answered', reason = null, client_minor = case when p_data ? 'client_minor' then public.insurance_whole(p_data, 'client_minor') else x.client_minor end where x.id = c.id;
  insert into public.insurance_claim_events (studio_id, claim_id, root_id, action, status, detail, source, actor_id, request_id)
  values (p_studio_id, c.id, c.root_id, 'answered', 'answered', jsonb_build_object('payment', p_id, 'paid_minor', v_paid, 'written_off_minor', v_off, 'credit_minor', v_paid - v_post), case when p_data->>'simulated' = 'true' then 'simulated' else 'manual' end, v_actor, p_id);
  return query select 'saved'::text, v_post, v_paid - v_post;
exception when check_violation or invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
  return query select 'invalid'::text, null::integer, null::integer;
end;
$$;

-- The insurer took the money back, or the entry was wrong. The payment stays; its refund and the restored bill say what changed.
create function public.insurance_reverse_payment(p_studio_id uuid, p_payment_id uuid, p_reason text) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.insurance_owner(p_studio_id); y public.insurance_payments%rowtype; c public.insurance_claims%rowtype; b public.visit_bills%rowtype;
begin
  if v_actor is null then return 'not_authorized'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 500 then return 'reason_needed'; end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance:' || p_studio_id::text, 0));
  select * into y from public.insurance_payments x where x.id = p_payment_id and x.studio_id = p_studio_id;
  if not found then return 'not_found'; end if;
  if y.reversed_at is not null then return 'saved'; end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(y.appointment_id));
  -- The money goes back and the visit owes it again: a refund that lowers the bill, then the bill as it stood, with any write-off undone.
  -- Written here and not through request_payment_refund, because the sale's tax never changed, so this refund carries none.
  -- The payment_refunds guards still hold: never more than the payment, never twice.
  select * into b from public.visit_bills x where x.studio_id = p_studio_id and x.appointment_id = y.appointment_id and x.superseded_at is null;
  if y.posted_minor > 0 then
    if y.posted_minor > public.payment_refundable_cents(null, y.external_payment_id) or y.posted_minor > b.total_cents then return 'already_refunded'; end if;
    insert into public.payment_refunds (studio_id, appointment_id, external_payment_id, amount_cents, currency, kind, reason, status, reduced_bill_id, submission_id, requested_by_practitioner_id, confirmed_by_practitioner_id)
    values (p_studio_id, y.appointment_id, y.external_payment_id, y.posted_minor, b.currency, 'price_reduction', btrim(p_reason), 'succeeded',
            public.visit_bill_supersede(p_studio_id, y.appointment_id, b.total_cents - y.posted_minor, 'Insurance payment taken back', v_actor), y.id, v_actor, v_actor);
  end if;
  if y.posted_minor + y.written_off_minor > 0 then
    perform public.visit_bill_supersede(p_studio_id, y.appointment_id, b.total_cents + y.written_off_minor, 'Insurance payment taken back', v_actor);
  end if;
  update public.insurance_payments x set reversed_at = now(), reverse_reason = btrim(p_reason) where x.id = y.id;
  select * into c from public.insurance_claims x where x.root_id = y.root_id and x.status <> 'corrected' order by x.version desc limit 1;
  if c.status = 'answered' and not exists (select 1 from public.insurance_payments x where x.root_id = y.root_id and x.reversed_at is null) then
    update public.insurance_claims x set status = 'pending', client_minor = null where x.id = c.id; c.status := 'pending';
  end if;
  insert into public.insurance_claim_events (studio_id, claim_id, root_id, action, status, detail, actor_id, request_id)
  values (p_studio_id, c.id, c.root_id, 'payment_reversed', c.status, jsonb_build_object('payment', y.id, 'paid_minor', y.paid_minor, 'reason', btrim(p_reason)), v_actor, gen_random_uuid());
  return 'saved';
exception when check_violation then return 'invalid';
end;
$$;
create function public.insurance_review_credit(p_studio_id uuid, p_payment_id uuid, p_note text) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.insurance_owner(p_studio_id); y public.insurance_payments%rowtype;
begin
  if v_actor is null then return 'not_authorized'; end if;
  if char_length(btrim(coalesce(p_note, ''))) not between 1 and 500 then return 'reason_needed'; end if;
  update public.insurance_payments x set credit_reviewed_at = now(), credit_note = btrim(p_note) where x.id = p_payment_id and x.studio_id = p_studio_id and x.credit_minor > 0 and x.credit_reviewed_at is null and x.reversed_at is null returning * into y;
  if not found then return 'not_found'; end if;
  insert into public.insurance_claim_events (studio_id, claim_id, root_id, action, status, detail, actor_id, request_id)
  select p_studio_id, c.id, c.root_id, 'credit_reviewed', c.status, jsonb_build_object('payment', y.id, 'credit_minor', y.credit_minor, 'note', btrim(p_note)), v_actor, gen_random_uuid() from public.insurance_claims c where c.id = y.claim_id;
  return 'saved';
end;
$$;

-- Month end. A claim is on one list at a time; the list is what the owner took to their claim service.
create function public.insurance_make_batch(p_studio_id uuid, p_id uuid, p_claims uuid[], p_data jsonb) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.insurance_owner(p_studio_id); n integer;
begin
  if v_actor is null then return 'not_authorized'; end if;
  if p_id is null or coalesce(cardinality(p_claims), 0) not between 1 and 1000 then return 'invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance:' || p_studio_id::text, 0));
  if exists (select 1 from public.insurance_batches b where b.id = p_id and b.studio_id = p_studio_id) then return 'saved'; end if;
  insert into public.insurance_batches (id, studio_id, from_day, to_day, payer_id, created_by) values (p_id, p_studio_id, public.insurance_day(p_data, 'from'), public.insurance_day(p_data, 'to'), nullif(p_data->>'payer_id', '')::uuid, v_actor);
  update public.insurance_claims c set batch_id = p_id where c.studio_id = p_studio_id and c.id = any (p_claims) and c.status = 'ready';
  get diagnostics n = row_count;
  if n <> (select count(distinct x) from unnest(p_claims) x) then raise exception 'claims changed' using errcode = 'P0001'; end if;
  return 'saved';
exception when raise_exception then return 'changed';
  when check_violation or not_null_violation or invalid_text_representation or foreign_key_violation then return 'invalid';
end;
$$;
create function public.insurance_batch_sent(p_studio_id uuid, p_id uuid, p_request_id uuid, p_data jsonb) returns text
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare v_actor uuid := public.insurance_owner(p_studio_id); v_on date := public.insurance_day(p_data, 'on'); v_done date;
begin
  if v_actor is null then return 'not_authorized'; end if;
  if v_on is null or p_request_id is null then return 'invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('insurance:' || p_studio_id::text, 0));
  select b.submitted_on into v_done from public.insurance_batches b where b.id = p_id and b.studio_id = p_studio_id;
  if not found then return 'not_found'; end if;
  if v_done is not null then return 'saved'; end if;
  update public.insurance_batches b set submitted_on = v_on, submitted_by = p_data->>'by', reference = nullif(btrim(p_data->>'reference'), '') where b.id = p_id;
  with moved as (
    update public.insurance_claims c set status = 'submitted', submitted_on = v_on, submitted_by = p_data->>'by', reference = nullif(btrim(p_data->>'reference'), '') where c.batch_id = p_id and c.studio_id = p_studio_id and c.status = 'ready' returning c.id, c.root_id)
  insert into public.insurance_claim_events (studio_id, claim_id, root_id, action, status, detail, actor_id, request_id)
  select p_studio_id, m.id, m.root_id, 'submitted', 'submitted', jsonb_strip_nulls(p_data), v_actor, p_request_id from moved m;
  return 'saved';
exception when check_violation or not_null_violation or invalid_datetime_format or datetime_field_overflow then return 'invalid';
end;
$$;

-- Visits whose open amount waits for an insurer, so no list, message or portal page asks the client for it.
create function public.insurance_waiting_visits(p_studio_id uuid, p_appointment_ids uuid[]) returns setof uuid
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select a.id from public.appointments a
   where a.studio_id = p_studio_id and a.id = any (p_appointment_ids) and (auth.role() = 'service_role' or public.is_studio_owner(p_studio_id))
     and public.insurance_covers(p_studio_id, a.id)
     and not exists (select 1 from public.insurance_claims c where c.appointment_id = a.id and (c.status = 'closed' or (c.status in ('answered', 'denied') and c.client_minor is not null)))
$$;

revoke execute on function public.insurance_money_guard(), public.insurance_bill_opened(), public.insurance_covers(uuid, uuid), public.insurance_visit_locked(uuid), public.insurance_claim_facts(uuid, uuid, uuid), public.insurance_claim_missing(jsonb, jsonb, integer), public.insurance_lines_valid(jsonb),
  public.insurance_owner(uuid), public.insurance_prepare_claim(uuid, uuid, uuid, uuid, jsonb), public.insurance_claim_act(uuid, uuid, integer, text, uuid, jsonb), public.insurance_open_bill(uuid, uuid, boolean),
  public.insurance_record_payment(uuid, uuid, uuid, boolean, jsonb), public.insurance_reverse_payment(uuid, uuid, text), public.insurance_review_credit(uuid, uuid, text),
  public.insurance_make_batch(uuid, uuid, uuid[], jsonb), public.insurance_batch_sent(uuid, uuid, uuid, jsonb), public.insurance_waiting_visits(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.insurance_prepare_claim(uuid, uuid, uuid, uuid, jsonb), public.insurance_claim_act(uuid, uuid, integer, text, uuid, jsonb), public.insurance_record_payment(uuid, uuid, uuid, boolean, jsonb),
  public.insurance_reverse_payment(uuid, uuid, text), public.insurance_review_credit(uuid, uuid, text), public.insurance_make_batch(uuid, uuid, uuid[], jsonb), public.insurance_batch_sent(uuid, uuid, uuid, jsonb),
  public.insurance_waiting_visits(uuid, uuid[]) to authenticated;
grant execute on function public.insurance_waiting_visits(uuid, uuid[]), public.insurance_covers(uuid, uuid) to service_role;

commit;
