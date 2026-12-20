-- ORDER: apply this BEFORE the application change ships
-- Migration 2 of 2: Hone Books V7 (categories, split receipts, income outside Hone,
-- budgets, import batches, receipt inbox and audit). Apply only after
-- 0569_practice_expenses.sql.
-- Must not be applied to any hosted database from this branch.
-- Rollback: supabase/rollbacks/0570_practice_books_v2.down.sql

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.practice_expenses') is null then
    raise exception 'practice_books_v2: apply 0569_practice_expenses.sql first' using errcode = 'check_violation';
  end if;
  if to_regclass('public.practice_expense_categories') is not null then
    raise exception 'practice_books_v2: already applied' using errcode = 'check_violation';
  end if;
end;
$$;

-- Per-studio category list. Built-in categories live in code and are stored here only once an
-- owner renames, reorders, archives or merges them. Rows are never deleted.
create table public.practice_expense_categories (
  studio_id    uuid not null references public.studios (id) on delete cascade,
  key          text not null check (key ~ '^[a-z0-9_]{1,64}$'),
  label        text not null check (char_length(label) between 1 and 60 and label !~ '^[=+@-]'),
  kind         text not null check (kind in ('operating', 'equipment', 'deposit', 'income')),
  consumable   boolean not null default false,
  sort_order   integer not null default 0,
  archived_at  timestamptz,
  merged_into  text,
  revision     uuid not null default gen_random_uuid(),
  updated_at   timestamptz not null default now(),
  primary key (studio_id, key),
  terminal boolean generated always as (merged_into is null) stored,
  requires_terminal boolean generated always as (true) stored,
  constraint practice_category_class unique (studio_id, key, kind, consumable, terminal),
  constraint practice_expense_categories_merge_fk foreign key (studio_id, merged_into, kind, consumable, requires_terminal)
    references public.practice_expense_categories (studio_id, key, kind, consumable, terminal) deferrable initially deferred,
  constraint practice_category_reserved check (
    case
      when key in ('machines', 'furniture') then kind = 'equipment'
      when key = 'deposits' then kind = 'deposit'
      when key in ('retail', 'electrolysis') then kind = 'income'
      when key ~ '^custom_[a-z0-9_]+$' then true
      else kind = 'operating'
    end
  ),
  constraint practice_category_side check (
    (kind = 'income' and (key in ('electrolysis','retail') or key ~ '^custom_[a-z0-9_]{1,53}$'))
    or (kind <> 'income' and key not in ('electrolysis','retail'))
  ),
  constraint practice_category_flags check (
    (not consumable or kind = 'operating') and
    (key <> 'processing_fees' or (not consumable and archived_at is null and kind = 'operating')) and
    (merged_into is null or (key not in ('processing_fees','electrolysis') and merged_into not in ('processing_fees','electrolysis')))
  ),
  constraint practice_expense_categories_no_self_merge check (merged_into is null or merged_into <> key)
);

create unique index practice_category_names on public.practice_expense_categories
  (studio_id, lower(btrim(regexp_replace(label, '[[:space:]]+', ' ', 'g')))) where merged_into is null;

create function public.practice_expense_categories_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'practice_expense_categories: archive or merge, never delete' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    if new.revision is distinct from old.revision then
      raise exception 'practice_expense_categories: stale revision' using errcode = '40001';
    end if;
    new.revision := gen_random_uuid();
    if new.kind <> old.kind or new.key <> old.key or new.studio_id <> old.studio_id then
      raise exception 'practice_expense_categories: a category keeps its accounting group' using errcode = '23514';
    end if;
    if old.merged_into is not null and new.merged_into is distinct from old.merged_into then
      raise exception 'practice_expense_categories: a merge is permanent' using errcode = '23514';
    end if;
    if old.archived_at is not null and new.archived_at is not null then
      new.archived_at := old.archived_at;
    end if;
    new.updated_at := now();
  end if;
  return new;
end;
$$;
create trigger practice_expense_categories_guard_trg before update or delete on public.practice_expense_categories
  for each row execute function public.practice_expense_categories_guard();

create table public.practice_import_batches (
  id             uuid primary key,
  studio_id      uuid not null references public.studios (id) on delete cascade,
  source         text not null check (char_length(source) between 1 and 120),
  expense_count  integer not null check (expense_count >= 0),
  income_count   integer not null check (income_count >= 0),
  created_by     uuid not null,
  created_at     timestamptz not null default now(),
  reversed_at    timestamptz,
  reversed_by    uuid,
  fingerprint    text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  constraint practice_import_batches_id_studio_key unique (id, studio_id),
  constraint practice_import_batches_reverse_pair check ((reversed_at is null) = (reversed_by is null)),
  constraint practice_import_batches_creator_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id) on delete restrict
);

alter table public.practice_expenses
  add column description       text check (description is null or char_length(description) <= 300),
  add column lines             jsonb check (lines is null or (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 2 and 50)),
  add column import_batch_id   uuid,
  add column receipt_reference text check (receipt_reference is null or char_length(receipt_reference) <= 500),
  add column original_currency     text check (original_currency is null or original_currency ~ '^[A-Z]{3}$'),
  add column original_amount_cents bigint,
  add constraint practice_expenses_original_pair check ((original_currency is null) = (original_amount_cents is null)),
  add constraint practice_expenses_original_differs check (original_currency is null or (original_currency <> currency and original_amount_cents <> 0 and sign(original_amount_cents) = sign(total_cents))),
  add constraint practice_expenses_batch_fk foreign key (import_batch_id, studio_id) references public.practice_import_batches (id, studio_id) on delete restrict;
create index practice_expenses_batch on public.practice_expenses (studio_id, import_batch_id) where import_batch_id is not null;

-- Constraint: split lines must add up to the receipt total; checked in the database too.
create schema books_internal;
revoke all on schema books_internal from public, anon, authenticated;
create function books_internal.practice_expense_lines_ok(p_lines jsonb, p_total bigint, p_tax bigint) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp
as $$
  select p_lines is null or (
    (select coalesce(sum((l->>'amountCents')::bigint), -1) from jsonb_array_elements(p_lines) l) = p_total
    and (select coalesce(sum((l->>'taxCents')::bigint), -1) from jsonb_array_elements(p_lines) l) = p_tax
    and not exists (select 1 from jsonb_array_elements(p_lines) l
                    where (l->>'amountCents')::bigint <= 0 or (l->>'taxCents')::bigint < 0
                       or (l->>'taxCents')::bigint >= (l->>'amountCents')::bigint
                       or coalesce(l->>'categoryKey', '') !~ '^[a-z0-9_]{1,64}$'))
$$;
revoke all on function books_internal.practice_expense_lines_ok(jsonb,bigint,bigint) from public, anon, authenticated;
grant execute on function books_internal.practice_expense_lines_ok(jsonb,bigint,bigint) to authenticated;
alter table public.practice_expenses add constraint practice_expenses_lines_sum check (books_internal.practice_expense_lines_ok(lines, total_cents, tax_cents));

-- Constraint: a stored currency changes only when the old amount and currency are kept as the original.
create function public.practice_expense_currency_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  if new.currency is distinct from old.currency
     and (new.original_currency is distinct from old.currency or new.original_amount_cents is distinct from old.total_cents) then
    raise exception 'practice_expenses: keep the original amount and currency when changing currency' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger practice_expense_currency_guard_trg before update on public.practice_expenses
  for each row execute function public.practice_expense_currency_guard();

-- Constraint: nothing joins an import batch after it has been undone, so a late retry can't revive it.
create function public.practice_import_batch_open() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if new.import_batch_id is not null and not exists (
    select 1 from public.practice_import_batches b where b.id = new.import_batch_id and b.studio_id = new.studio_id and b.reversed_at is null for share) then
    raise exception 'practice import: this import was undone' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger practice_expenses_batch_open_trg before insert on public.practice_expenses
  for each row execute function public.practice_import_batch_open();

alter table public.practice_expense_receipts
  add column discarded_at timestamptz,
  add column discarded_by uuid,
  add constraint practice_expense_receipts_discard_pair check ((discarded_at is null) = (discarded_by is null));

create table public.practice_external_income (
  id                 uuid primary key default gen_random_uuid(),
  studio_id          uuid not null references public.studios (id) on delete cascade,
  client_request_id  uuid not null,
  received_on        date not null,
  category_key       text not null check (category_key in ('electrolysis', 'retail') or category_key ~ '^custom_[a-z0-9_]{1,53}$'),
  amount_cents       bigint not null check (amount_cents <> 0 and abs(amount_cents) <= 99999999999),
  tax_cents          bigint not null default 0,
  currency           text not null check (currency ~ '^[A-Z]{3}$'),
  original_currency  text check (original_currency is null or original_currency ~ '^[A-Z]{3}$'),
  original_amount_cents bigint,
  description        text check (description is null or char_length(description) <= 300),
  import_batch_id    uuid,
  voided_at          timestamptz,
  voided_by          uuid,
  created_by         uuid not null,
  created_at         timestamptz not null default now(),
  constraint practice_external_income_tax_lt check (abs(tax_cents) < abs(amount_cents) and (tax_cents = 0 or sign(tax_cents) = sign(amount_cents))),
  constraint practice_external_income_original_pair check ((original_currency is null) = (original_amount_cents is null)),
  constraint practice_external_income_original_differs check (original_currency is null or (original_currency <> currency and original_amount_cents <> 0 and sign(original_amount_cents) = sign(amount_cents))),
  constraint practice_external_income_void_pair check ((voided_at is null) = (voided_by is null)),
  constraint practice_external_income_request_key unique (studio_id, client_request_id),
  constraint practice_external_income_batch_fk foreign key (import_batch_id, studio_id) references public.practice_import_batches (id, studio_id) on delete restrict,
  constraint practice_external_income_creator_fk foreign key (created_by, studio_id) references public.practitioners (id, studio_id) on delete restrict
);
create index practice_external_income_studio_date on public.practice_external_income (studio_id, received_on);

-- Constraint: treatment income Hone already records (from the studio's start) can't also be entered here.
create function public.practice_external_income_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare v_from date;
begin
  if tg_op = 'DELETE' then
    raise exception 'practice_external_income: income is voided, not deleted' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    if old.voided_at is not null then
      raise exception 'practice_external_income: voided income cannot change' using errcode = '23514';
    end if;
    if new.currency is distinct from old.currency
       and new.original_currency is not distinct from old.currency and new.original_amount_cents is not distinct from old.amount_cents
       and row(new.studio_id, new.received_on, new.category_key, new.client_request_id, new.import_batch_id, new.voided_at)
           is not distinct from row(old.studio_id, old.received_on, old.category_key, old.client_request_id, old.import_batch_id, old.voided_at) then
      return new;
    end if;
    if row(new.studio_id, new.received_on, new.category_key, new.amount_cents, new.tax_cents, new.currency, new.original_currency, new.original_amount_cents, new.client_request_id, new.import_batch_id)
       is distinct from row(old.studio_id, old.received_on, old.category_key, old.amount_cents, old.tax_cents, old.currency, old.original_currency, old.original_amount_cents, old.client_request_id, old.import_batch_id) then
      raise exception 'practice_external_income: void and re-enter instead of editing amounts' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.import_batch_id is not null and not exists (
    select 1 from public.practice_import_batches b where b.id = new.import_batch_id and b.studio_id = new.studio_id and b.reversed_at is null for share) then
    raise exception 'practice import: this import was undone' using errcode = '23514';
  end if;
  select (s.created_at at time zone coalesce(s.timezone, 'UTC'))::date into v_from from public.studios s where s.id = new.studio_id;
  if tg_op = 'INSERT' and not exists (
    select 1 from public.practice_expense_categories c
      where c.studio_id = new.studio_id and c.key = new.category_key and c.kind = 'income'
        and c.archived_at is null and c.merged_into is null
  ) and (new.category_key not in ('electrolysis', 'retail') or exists (
    select 1 from public.practice_expense_categories c
      where c.studio_id = new.studio_id and c.key = new.category_key
  )) then
    raise exception 'Choose an active income category' using errcode = '23514';
  end if;
  if new.category_key = 'electrolysis' and v_from is not null and new.received_on >= v_from then
    raise exception 'practice_external_income: Hone Statements already record treatments from %', v_from using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger practice_external_income_guard_trg before insert or update or delete on public.practice_external_income
  for each row execute function public.practice_external_income_guard();

create table public.practice_budgets (
  studio_id      uuid not null references public.studios (id) on delete cascade,
  category_key   text not null check (category_key ~ '^[a-z0-9_]{1,64}$'),
  monthly_cents  bigint not null check (monthly_cents > 0 and monthly_cents <= 9999999999),
  primary key (studio_id, category_key)
);

create table public.practice_finance_settings (
  studio_id                    uuid primary key references public.studios (id) on delete cascade,
  revenue_target_monthly_cents bigint check (revenue_target_monthly_cents is null or revenue_target_monthly_cents > 0),
  budget_currency              text check (budget_currency is null or budget_currency ~ '^[A-Z]{3}$')
);

create table public.practice_finance_audit (
  id         bigint generated always as identity primary key,
  studio_id  uuid not null references public.studios (id) on delete cascade,
  actor_id   uuid not null,
  entity     text not null check (entity in ('category', 'budget', 'income', 'import_batch', 'expense', 'receipt')),
  entity_id  uuid,
  action     text not null check (char_length(action) between 1 and 40),
  detail     jsonb not null default '{}'::jsonb,
  at         timestamptz not null default now(),
  constraint practice_finance_audit_actor_fk foreign key (actor_id, studio_id) references public.practitioners (id, studio_id) on delete restrict
);
create function public.practice_finance_audit_append_only() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$ begin raise exception 'practice_finance_audit: append-only' using errcode = '23514'; end; $$;
create trigger practice_finance_audit_append_only_trg before update or delete on public.practice_finance_audit
  for each row execute function public.practice_finance_audit_append_only();

alter table public.practice_expense_categories enable row level security;
alter table public.practice_import_batches enable row level security;
alter table public.practice_external_income enable row level security;
alter table public.practice_budgets enable row level security;
alter table public.practice_finance_settings enable row level security;
alter table public.practice_finance_audit enable row level security;

create policy practice_expense_categories_owner_all on public.practice_expense_categories for all to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));
create policy practice_import_batches_owner_select on public.practice_import_batches for select to authenticated using (public.is_studio_owner(studio_id));
create policy practice_import_batches_owner_insert on public.practice_import_batches for insert to authenticated with check (public.is_studio_owner(studio_id));
create policy practice_import_batches_owner_update on public.practice_import_batches for update to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));
create policy practice_external_income_owner_select on public.practice_external_income for select to authenticated using (public.is_studio_owner(studio_id));
create policy practice_external_income_owner_insert on public.practice_external_income for insert to authenticated with check (public.is_studio_owner(studio_id));
create policy practice_external_income_owner_update on public.practice_external_income for update to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));
create policy practice_budgets_owner_all on public.practice_budgets for all to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));
create policy practice_finance_settings_owner_all on public.practice_finance_settings for all to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));
create policy practice_finance_audit_owner_select on public.practice_finance_audit for select to authenticated using (public.is_studio_owner(studio_id));
create function public.practice_category_record_change() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  prior jsonb;
  current_row jsonb := to_jsonb(new) - 'updated_at' - 'revision';
begin
  if tg_op = 'UPDATE' then
    prior := to_jsonb(old) - 'updated_at' - 'revision';
    if prior = current_row then return new; end if;
  end if;
  select p.id into strict actor from public.practitioners p
  where p.studio_id = new.studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner';
  insert into public.practice_finance_audit(studio_id,actor_id,entity,action,detail)
  values(new.studio_id,actor,'category',lower(tg_op),jsonb_build_object('before',prior,'after',current_row));
  return new;
end;
$$;
revoke all on function public.practice_category_record_change() from public, anon, authenticated;
create trigger practice_category_record_change_trg after insert or update on public.practice_expense_categories
  for each row execute function public.practice_category_record_change();

create function books_internal.practice_finance_actor_is_me(p_actor uuid, p_studio uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$ select exists (select 1 from public.practitioners p where p.id = p_actor and p.studio_id = p_studio and p.user_id = auth.uid() and p.active) $$;
revoke all on function books_internal.practice_finance_actor_is_me(uuid, uuid) from public, anon, authenticated;
grant execute on function books_internal.practice_finance_actor_is_me(uuid, uuid) to authenticated;
create policy practice_finance_audit_owner_insert on public.practice_finance_audit for insert to authenticated with check (entity <> 'category' and public.is_studio_owner(studio_id) and books_internal.practice_finance_actor_is_me(actor_id, studio_id));
create policy practice_expense_receipts_owner_update on public.practice_expense_receipts for update to authenticated using (public.is_studio_owner(studio_id)) with check (public.is_studio_owner(studio_id));

revoke all on public.practice_expense_categories, public.practice_import_batches, public.practice_external_income, public.practice_budgets, public.practice_finance_settings, public.practice_finance_audit from anon;
grant select, insert, update on public.practice_expense_categories, public.practice_import_batches, public.practice_external_income, public.practice_finance_settings to authenticated;
grant select, insert, update, delete on public.practice_budgets to authenticated;
grant select, insert on public.practice_finance_audit to authenticated;
grant update (discarded_at, discarded_by) on public.practice_expense_receipts to authenticated;
revoke execute on function public.practice_external_income_guard(), public.practice_expense_categories_guard(),
  public.practice_finance_audit_append_only(), public.practice_expense_currency_guard(), public.practice_import_batch_open()
  from public, anon, authenticated;

do $$
begin
  if to_regclass('storage.objects') is not null then
    execute $p$create policy practice_receipts_owner_delete on storage.objects for delete to authenticated
      using (bucket_id = 'practice-receipts'
        and not exists (select 1 from public.practice_expense_receipts r where r.storage_path = storage.objects.name and r.discarded_at is null)
        and public.is_studio_owner(case when (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then ((storage.foldername(name))[1])::uuid end))$p$;
  end if;
end;
$$;

-- A row lock conflicting with FOR SHARE serializes reversal against both kinds of import.
create function books_internal.reverse_import() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' and new.reversed_at is null then return new; end if;
  if tg_op <> 'UPDATE' or old.reversed_at is not null or new.reversed_at is null
     or (to_jsonb(old) - 'reversed_at' - 'reversed_by') is distinct from (to_jsonb(new) - 'reversed_at' - 'reversed_by')
     or not exists (select 1 from public.practitioners p where p.id = new.reversed_by and p.studio_id = new.studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner') then
    raise exception 'Invalid import reversal' using errcode = '23514';
  end if;
  update public.practice_expenses set voided_at = new.reversed_at, voided_by = new.reversed_by
    where studio_id = new.studio_id and import_batch_id = new.id and voided_at is null;
  update public.practice_external_income set voided_at = new.reversed_at, voided_by = new.reversed_by
    where studio_id = new.studio_id and import_batch_id = new.id and voided_at is null;
  insert into public.practice_finance_audit(studio_id,actor_id,entity,entity_id,action)
    values(new.studio_id,new.reversed_by,'import_batch',new.id,'reverse');
  return new;
end;
$$;
create trigger practice_reverse_import before insert or update on public.practice_import_batches
  for each row execute function books_internal.reverse_import();

create function books_internal.check_expense_links() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and old.import_batch_id is distinct from new.import_batch_id then
    raise exception 'Import identity is fixed' using errcode = '23514';
  end if;
  if new.receipt_id is not null and not exists (
    select 1 from public.practice_expense_receipts r
      where r.id = new.receipt_id and r.studio_id = new.studio_id and r.discarded_at is null for share
  ) then
    raise exception 'Receipt unavailable' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger practice_check_expense_links before insert or update of receipt_id, import_batch_id on public.practice_expenses
  for each row execute function books_internal.check_expense_links();

alter table public.practice_recurring_expenses
  add column first_receipt_id uuid,
  add constraint practice_first_receipt_fk foreign key (first_receipt_id,studio_id)
    references public.practice_expense_receipts(id,studio_id) on delete restrict;

create function books_internal.check_first_receipt() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and old.first_receipt_id is distinct from new.first_receipt_id then
    raise exception 'Initial receipt cannot be changed' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and new.occurrences < old.occurrences then
    raise exception 'Occurrence count cannot decrease' using errcode = '23514';
  end if;
  if new.occurrences > 0 then
    new.first_receipt_id := null;
    return new;
  end if;
  if new.first_receipt_id is not null and not exists (
    select 1 from public.practice_expense_receipts r
    where r.studio_id = new.studio_id and r.id = new.first_receipt_id and r.discarded_at is null for share
  ) then raise exception 'Receipt unavailable' using errcode = '23514'; end if;
  return new;
end;
$$;
create trigger practice_check_first_receipt before insert or update of first_receipt_id, occurrences on public.practice_recurring_expenses
  for each row execute function books_internal.check_first_receipt();
revoke all on function books_internal.check_first_receipt() from public, anon, authenticated;

create function books_internal.check_receipt_discard() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
begin
  if old.discarded_at is not null or new.discarded_at is null
     or not exists (select 1 from public.practitioners p where p.id = new.discarded_by and p.studio_id = new.studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner')
     or exists (select 1 from public.practice_recurring_expenses t where t.studio_id = new.studio_id and t.first_receipt_id = new.id)
     or exists (select 1 from public.practice_expenses e where e.studio_id = new.studio_id and e.receipt_id = new.id) then
    raise exception 'Receipt in use or already discarded' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger practice_check_receipt_discard before update on public.practice_expense_receipts
  for each row execute function books_internal.check_receipt_discard();
revoke all on function books_internal.reverse_import(), books_internal.check_expense_links(),
  books_internal.check_receipt_discard() from public, anon, authenticated;

commit;
