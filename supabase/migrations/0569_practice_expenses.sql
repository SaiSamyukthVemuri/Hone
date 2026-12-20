-- ORDER: apply this BEFORE the application change ships
-- Migration: practice expenses (Hone Financials, Freshbos integration).
-- Synthetic qualification only. Hosted application requires separate approval.
--
-- Shape follows Freshbos's expenses / recurring_expenses / recurring_expense_runs / files tables
-- (src/db/schema.ts at 80e65030), changed for Hone: every row carries studio_id, money is bigint
-- minor units (Freshbos keeps decimal text), tax is one recorded amount plus a recoverable flag,
-- business-use percent is added, rows are voided instead of deleted, and every change is audited.

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.studios') is null or to_regclass('public.practitioners') is null
     or to_regprocedure('public.is_studio_owner(uuid)') is null then
    raise exception 'practice_expenses: studios, practitioners or is_studio_owner is missing' using errcode = 'check_violation';
  end if;
  if to_regclass('public.practice_expenses') is not null then
    raise exception 'practice_expenses: already exists' using errcode = 'check_violation';
  end if;
end;
$$;

create table public.practice_expense_receipts (
  id            uuid primary key default gen_random_uuid(),
  studio_id     uuid not null references public.studios (id) on delete cascade,
  storage_path  text not null check (storage_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{2,5}$'),
  media_type    text not null check (media_type in ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'application/pdf')),
  byte_size     integer not null check (byte_size between 1 and 10485760),
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  original_name text check (original_name is null or char_length(original_name) <= 200),
  uploaded_by   uuid not null,
  uploaded_at   timestamptz not null default now(),
  constraint practice_expense_receipts_id_studio_key unique (id, studio_id),
  constraint practice_expense_receipts_path_studio check (
    storage_path = studio_id::text || '/' || id::text || '.' ||
      case media_type when 'image/jpeg' then 'jpg' when 'application/pdf' then 'pdf' else split_part(media_type, '/', 2) end
  ),
  constraint practice_expense_receipts_uploader_fk foreign key (uploaded_by, studio_id) references public.practitioners (id, studio_id) on delete restrict
);
create index practice_expense_receipts_sha on public.practice_expense_receipts (studio_id, sha256);

create table public.practice_recurring_expenses (
  id                    uuid primary key default gen_random_uuid(),
  studio_id             uuid not null references public.studios (id) on delete cascade,
  frequency             text not null check (frequency ~ '^[0-9]{0,3}[dwmy]$'),
  next_date             date,
  anchor_day            smallint check (anchor_day between 1 and 31),
  end_date              date,
  occurrences           integer not null default 0 check (occurrences >= 0),
  paused                boolean not null default false,
  vendor                text check (vendor is null or char_length(vendor) <= 200),
  category_key          text not null check (char_length(category_key) between 1 and 60),
  total_cents           bigint not null check (total_cents > 0 and total_cents <= 99999999999),
  tax_cents             bigint not null default 0 check (tax_cents >= 0),
  tax_recoverable       boolean not null default false,
  business_use_percent  smallint not null default 100 check (business_use_percent between 1 and 100),
  currency              text not null check (currency ~ '^[A-Z]{3}$'),
  payment_method        text not null check (payment_method in ('card', 'debit', 'cash', 'e_transfer', 'bank', 'other')),
  notes                 text check (notes is null or char_length(notes) <= 2000),
  created_by            uuid not null,
  created_at            timestamptz not null default now(),
  constraint practice_recurring_expenses_id_studio_key unique (id, studio_id),
  constraint practice_recurring_expenses_tax_lt_total check (tax_cents < total_cents),
  constraint practice_recurring_expenses_creator_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id) on delete restrict
);

create table public.practice_expenses (
  id                     uuid primary key default gen_random_uuid(),
  studio_id              uuid not null references public.studios (id) on delete cascade,
  client_request_id      uuid not null,
  incurred_on            date not null,
  vendor                 text check (vendor is null or char_length(vendor) <= 200),
  category_key           text not null check (char_length(category_key) between 1 and 60),
  total_cents            bigint not null check (total_cents <> 0 and abs(total_cents) <= 99999999999),
  tax_cents              bigint not null default 0,
  tax_recoverable        boolean not null default false,
  business_use_percent   smallint not null default 100 check (business_use_percent between 1 and 100),
  currency               text not null check (currency ~ '^[A-Z]{3}$'),
  payment_method         text not null check (payment_method in ('card', 'debit', 'cash', 'e_transfer', 'bank', 'other')),
  notes                  text check (notes is null or char_length(notes) <= 2000),
  receipt_id             uuid,
  recurring_template_id  uuid,
  recurring_date         date,
  voided_at              timestamptz,
  voided_by              uuid,
  created_by             uuid not null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  -- Constraint: a refund is negative; its tax is negative too and smaller than the refund.
  constraint practice_expenses_tax_lt_total check (abs(tax_cents) < abs(total_cents) and (tax_cents = 0 or sign(tax_cents) = sign(total_cents))),
  constraint practice_expenses_recoverable_needs_tax check (not tax_recoverable or tax_cents <> 0),
  constraint practice_expenses_void_pair check ((voided_at is null) = (voided_by is null)),
  constraint practice_expenses_recurring_pair check ((recurring_template_id is null) = (recurring_date is null)),
  -- Idempotency: a retried save is the same row.
  constraint practice_expenses_request_key unique (studio_id, client_request_id),
  -- Freshbos's run claim, as a constraint: one expense per template per date.
  constraint practice_expenses_recurring_once unique (studio_id, recurring_template_id, recurring_date),
  constraint practice_expenses_receipt_fk foreign key (receipt_id, studio_id) references public.practice_expense_receipts (id, studio_id) on delete restrict,
  constraint practice_expenses_template_fk foreign key (recurring_template_id, studio_id) references public.practice_recurring_expenses (id, studio_id) on delete restrict,
  constraint practice_expenses_creator_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id) on delete restrict,
  constraint practice_expenses_voider_fk foreign key (voided_by, studio_id) references public.practitioners (id, studio_id) on delete restrict
);
create index practice_expenses_studio_date on public.practice_expenses (studio_id, incurred_on);

-- Append-only audit of every expense change (who, when, before and after).
create table public.practice_expense_events (
  id           bigint generated always as identity primary key,
  studio_id    uuid not null references public.studios (id) on delete cascade,
  expense_id   uuid not null,
  action       text not null check (action in ('created', 'updated', 'voided')),
  actor_user   uuid,
  before_row   jsonb,
  after_row    jsonb not null,
  at           timestamptz not null default now()
);
create index practice_expense_events_expense on public.practice_expense_events (studio_id, expense_id, at);

create function public.practice_expenses_guard() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'practice_expenses: expenses are voided, not deleted' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    if old.voided_at is not null then
      raise exception 'practice_expenses: a voided expense cannot change' using errcode = '23514';
    end if;
    if new.studio_id <> old.studio_id or new.id <> old.id or new.client_request_id <> old.client_request_id
       or new.created_by <> old.created_by or new.created_at <> old.created_at
       or new.recurring_template_id is distinct from old.recurring_template_id
       or new.recurring_date is distinct from old.recurring_date then
      raise exception 'practice_expenses: identity columns are fixed' using errcode = '23514';
    end if;
    new.updated_at := now();
  end if;
  insert into public.practice_expense_events (studio_id, expense_id, action, actor_user, before_row, after_row)
  values (new.studio_id, new.id,
          case when tg_op = 'INSERT' then 'created' when new.voided_at is not null and old.voided_at is null then 'voided' else 'updated' end,
          auth.uid(),
          case when tg_op = 'UPDATE' then to_jsonb(old) else null end,
          to_jsonb(new));
  return new;
end;
$$;
create trigger practice_expenses_guard_trg before insert or update or delete on public.practice_expenses
  for each row execute function public.practice_expenses_guard();

create function public.practice_expense_events_append_only() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$ begin raise exception 'practice_expense_events: append-only' using errcode = '23514'; end; $$;
create trigger practice_expense_events_append_only_trg before update or delete on public.practice_expense_events
  for each row execute function public.practice_expense_events_append_only();

-- Owner-only. Staff, other studios and anonymous users see nothing.
alter table public.practice_expenses enable row level security;
alter table public.practice_expense_receipts enable row level security;
alter table public.practice_recurring_expenses enable row level security;
alter table public.practice_expense_events enable row level security;

create policy practice_expenses_owner_select on public.practice_expenses for select to authenticated using (public.is_studio_owner(studio_id));
create policy practice_expenses_owner_insert on public.practice_expenses for insert to authenticated with check (public.is_studio_owner(studio_id));
create policy practice_expenses_owner_update on public.practice_expenses for update to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));

create policy practice_expense_receipts_owner_select on public.practice_expense_receipts for select to authenticated using (public.is_studio_owner(studio_id));
create policy practice_expense_receipts_owner_insert on public.practice_expense_receipts for insert to authenticated with check (public.is_studio_owner(studio_id));

create policy practice_recurring_owner_select on public.practice_recurring_expenses for select to authenticated using (public.is_studio_owner(studio_id));
create policy practice_recurring_owner_insert on public.practice_recurring_expenses for insert to authenticated with check (public.is_studio_owner(studio_id));
create policy practice_recurring_owner_update on public.practice_recurring_expenses for update to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));

create policy practice_expense_events_owner_select on public.practice_expense_events for select to authenticated using (public.is_studio_owner(studio_id));

revoke all on public.practice_expenses, public.practice_expense_receipts, public.practice_recurring_expenses, public.practice_expense_events from anon;
grant select, insert, update on public.practice_expenses, public.practice_recurring_expenses to authenticated;
grant select, insert on public.practice_expense_receipts to authenticated;
grant select on public.practice_expense_events to authenticated;
revoke execute on function public.practice_expenses_guard(), public.practice_expense_events_append_only() from public, anon, authenticated;

-- Private bucket for receipt originals, keyed <studio_id>/<receipt_id>.<ext>.
-- (Storage section is skipped where the storage schema is absent, e.g. the local isolation harness.)
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('practice-receipts', 'practice-receipts', false, 10485760,
            array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','application/pdf'])
    on conflict (id) do nothing;
    if not exists (
      select 1 from storage.buckets where id = 'practice-receipts' and name = 'practice-receipts'
        and public is false and file_size_limit = 10485760
        and allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','application/pdf']
    ) then
      raise exception 'practice-receipts bucket configuration mismatch' using errcode = '23514';
    end if;
    execute $p$create policy practice_receipts_owner_read on storage.objects for select to authenticated
      using (bucket_id = 'practice-receipts' and public.is_studio_owner(case when (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then ((storage.foldername(name))[1])::uuid end))$p$;
    execute $p$create policy practice_receipts_owner_write on storage.objects for insert to authenticated
      with check (bucket_id = 'practice-receipts'
        and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|png|gif|webp|heic|heif|pdf)$'
        and public.is_studio_owner(case when (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then ((storage.foldername(name))[1])::uuid end))$p$;
  end if;
end;
$$;

commit;
