-- 0506: studio email branding, template versions and the email-assets bucket.
-- ORDER: apply this BEFORE the application change ships
-- Additive. No backfill. No studio is activated: email_templates_activated_at stays NULL,
-- and with it NULL every send path keeps today's templates byte for byte.
-- Content is JSON the application parses at its boundary; the database bounds size and shape.
-- Writers are owner-only SECURITY DEFINER commands. Sending reads go through service_role.
begin;
set local lock_timeout = '5s';

-- Public read is required: mail clients fetch the logo without credentials.
-- No storage.objects policy is created for any role: only the server (service role)
-- writes, after the owner command below has authorized the change.
do $$
begin
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('studio-email-assets', 'studio-email-assets', true, 1048576, array['image/png', 'image/jpeg'])
  on conflict (id) do update
     set public = true,
         file_size_limit = excluded.file_size_limit,
         allowed_mime_types = excluded.allowed_mime_types;
exception when insufficient_privilege or undefined_table then
  raise notice 'skipping storage.buckets insert; create a PUBLIC bucket named studio-email-assets (1048576-byte limit, image/png and image/jpeg only) manually';
end $$;

alter table public.studios add column email_templates_activated_at timestamptz;

-- Owners may update their studio row under RLS, so the column needs its own guard:
-- no browser role, owners included, may change it. The service-role command below may.
create function public.guard_email_templates_activation() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if new.email_templates_activated_at is distinct from old.email_templates_activated_at
     and current_user in ('anon', 'authenticated') then
    raise exception 'email_templates_activated_at is operator-controlled; role % may not change it', current_user
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.guard_email_templates_activation() from public, anon, authenticated, service_role;
create trigger studios_guard_email_templates_activation
  before update of email_templates_activated_at on public.studios
  for each row execute function public.guard_email_templates_activation();

-- settings and logo_path are what sending reads. A saved branding change waits in draft_*
-- until it is published, so an unsaved or unpublished change never reaches a client.
create table public.studio_email_branding (
  studio_id uuid primary key references public.studios(id) on delete cascade,
  revision bigint not null check (revision > 0),
  settings jsonb not null check (jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 16384),
  logo_path text check (logo_path ~ '^studio/[0-9a-f-]{36}/[A-Za-z0-9_-]{16,64}\.(png|jpg)$'),
  draft_settings jsonb check (draft_settings is null or (jsonb_typeof(draft_settings) = 'object' and octet_length(draft_settings::text) <= 16384)),
  draft_logo_path text check (draft_logo_path ~ '^studio/[0-9a-f-]{36}/[A-Za-z0-9_-]{16,64}\.(png|jpg)$'),
  published_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (logo_path is null or logo_path like 'studio/' || studio_id::text || '/%'),
  check (draft_logo_path is null or draft_logo_path like 'studio/' || studio_id::text || '/%'),
  check (draft_settings is not null or draft_logo_path is null)
);
alter table public.studio_email_branding enable row level security;
create policy studio_email_branding_owner_read on public.studio_email_branding
  for select to authenticated using (public.is_studio_owner(studio_id));
revoke all on public.studio_email_branding from public, anon, authenticated, service_role;
grant select on public.studio_email_branding to authenticated, service_role;

create table public.studio_email_branding_versions (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id) on delete cascade,
  revision bigint not null check (revision > 0),
  settings jsonb not null check (jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 16384),
  logo_path text check (logo_path ~ '^studio/[0-9a-f-]{36}/[A-Za-z0-9_-]{16,64}\.(png|jpg)$'),
  published_at timestamptz not null default now(),
  published_by uuid,
  unique (studio_id, revision),
  check (logo_path is null or logo_path like 'studio/' || studio_id::text || '/%')
);
alter table public.studio_email_branding_versions enable row level security;
create policy studio_email_branding_versions_owner_read on public.studio_email_branding_versions
  for select to authenticated using (public.is_studio_owner(studio_id));
revoke all on public.studio_email_branding_versions from public, anon, authenticated, service_role;
grant select on public.studio_email_branding_versions to authenticated, service_role;

create table public.studio_email_template_versions (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id) on delete cascade,
  template_key text not null check (template_key ~ '^[a-z][a-z0-9_]{2,63}$'),
  version integer not null check (version > 0),
  state text not null check (state in ('draft', 'published', 'superseded')),
  source text not null check (source in ('edit', 'restore_default', 'revert')),
  content jsonb check (content is null or (jsonb_typeof(content) = 'object' and octet_length(content::text) <= 65536)),
  branding_override jsonb check (branding_override is null or (jsonb_typeof(branding_override) = 'object' and octet_length(branding_override::text) <= 8192)),
  reverted_from uuid references public.studio_email_template_versions(id) on delete set null,
  created_at timestamptz not null default now(),
  created_by uuid,
  published_at timestamptz,
  published_by uuid,
  unique (studio_id, template_key, version),
  check ((source = 'restore_default') = (content is null)),
  check ((state = 'draft') = (published_at is null))
);
create unique index studio_email_template_one_draft on public.studio_email_template_versions (studio_id, template_key) where state = 'draft';
create unique index studio_email_template_one_published on public.studio_email_template_versions (studio_id, template_key) where state = 'published';
alter table public.studio_email_template_versions enable row level security;
create policy studio_email_template_versions_owner_read on public.studio_email_template_versions
  for select to authenticated using (public.is_studio_owner(studio_id));
revoke all on public.studio_email_template_versions from public, anon, authenticated, service_role;
grant select on public.studio_email_template_versions to authenticated, service_role;

-- Versions only ever go up, even when a discarded draft's row is deleted, so a stale tab's version never matches again.
create table public.studio_email_template_counters (
  studio_id uuid not null references public.studios(id) on delete cascade,
  template_key text not null check (template_key ~ '^[a-z][a-z0-9_]{2,63}$'),
  last_version integer not null check (last_version > 0),
  primary key (studio_id, template_key)
);
alter table public.studio_email_template_counters enable row level security;
revoke all on public.studio_email_template_counters from public, anon, authenticated, service_role;

create function public.email_template_guard(p_studio_id uuid, p_template_key text) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_studio_owner(p_studio_id) then
    raise exception 'Only the studio owner can change email templates' using errcode = '42501';
  end if;
  if p_template_key is not null and p_template_key !~ '^[a-z][a-z0-9_]{2,63}$' then
    raise exception 'Unknown email template' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('email_template:' || p_studio_id::text || ':' || coalesce(p_template_key, '*'), 0));
end;
$$;

create function public.email_template_next_version(p_studio_id uuid, p_template_key text) returns integer
language sql security definer set search_path = pg_catalog, public, pg_temp as $$
  insert into public.studio_email_template_counters as c (studio_id, template_key, last_version)
  values (p_studio_id, p_template_key, coalesce((select max(version) from public.studio_email_template_versions where studio_id = p_studio_id and template_key = p_template_key), 0) + 1)
  on conflict (studio_id, template_key) do update
    set last_version = greatest(c.last_version, coalesce((select max(version) from public.studio_email_template_versions where studio_id = p_studio_id and template_key = p_template_key), 0)) + 1
  returning last_version;
$$;

-- Saves the branding DRAFT only. Sending keeps reading the published settings.
create function public.save_studio_email_branding(p_studio_id uuid, p_expected_revision bigint, p_settings jsonb, p_logo_path text)
returns public.studio_email_branding
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_old public.studio_email_branding; v_new public.studio_email_branding;
begin
  perform public.email_template_guard(p_studio_id, null);
  if p_settings is null then raise exception 'Branding needs settings' using errcode = '23502'; end if;
  select * into v_old from public.studio_email_branding where studio_id = p_studio_id for update;
  if p_expected_revision is distinct from coalesce(v_old.revision, 0) then
    raise exception 'Branding changed. Refresh and try again' using errcode = 'HN409';
  end if;
  insert into public.studio_email_branding (studio_id, revision, settings, draft_settings, draft_logo_path, updated_by)
  values (p_studio_id, 1, '{}'::jsonb, p_settings, p_logo_path, auth.uid())
  on conflict (studio_id) do update set revision = public.studio_email_branding.revision + 1,
    draft_settings = excluded.draft_settings, draft_logo_path = excluded.draft_logo_path,
    updated_at = now(), updated_by = excluded.updated_by
  returning * into v_new;
  return v_new;
end;
$$;

-- Called with the studio-wide guard lock held. Returns true when a branding draft was applied.
create function public.email_branding_apply_draft(p_studio_id uuid, p_expected_revision bigint, p_publish boolean)
returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_row public.studio_email_branding;
begin
  select * into v_row from public.studio_email_branding where studio_id = p_studio_id for update;
  if p_expected_revision is distinct from coalesce(v_row.revision, 0) then
    raise exception 'Branding changed. Refresh and try again' using errcode = 'HN409';
  end if;
  if v_row.studio_id is null or v_row.draft_settings is null then return false; end if;
  if p_publish then
    update public.studio_email_branding
       set revision = revision + 1, settings = draft_settings, logo_path = draft_logo_path,
           draft_settings = null, draft_logo_path = null, published_at = now(), updated_at = now(), updated_by = auth.uid()
     where studio_id = p_studio_id returning * into v_row;
    insert into public.studio_email_branding_versions (studio_id, revision, settings, logo_path, published_by)
    values (p_studio_id, v_row.revision, v_row.settings, v_row.logo_path, auth.uid());
  else
    update public.studio_email_branding
       set revision = revision + 1, draft_settings = null, draft_logo_path = null, updated_at = now(), updated_by = auth.uid()
     where studio_id = p_studio_id;
  end if;
  return true;
end;
$$;

-- The expected versions are 0 when the caller saw none. Every save takes a new version, and the
-- published version is checked too, so a stale tab cannot save after another tab published.
create function public.save_email_template_draft(p_studio_id uuid, p_template_key text, p_expected_draft_version integer, p_expected_published_version integer, p_content jsonb, p_branding_override jsonb)
returns public.studio_email_template_versions
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_draft public.studio_email_template_versions; v_row public.studio_email_template_versions; v_next integer; v_published integer;
begin
  perform public.email_template_guard(p_studio_id, p_template_key);
  if p_content is null then raise exception 'A draft needs content' using errcode = '23502'; end if;
  select * into v_draft from public.studio_email_template_versions
    where studio_id = p_studio_id and template_key = p_template_key and state = 'draft';
  select version into v_published from public.studio_email_template_versions
    where studio_id = p_studio_id and template_key = p_template_key and state = 'published';
  if p_expected_draft_version is distinct from coalesce(v_draft.version, 0)
     or p_expected_published_version is distinct from coalesce(v_published, 0) then
    raise exception 'This template changed. Refresh and try again' using errcode = 'HN409';
  end if;
  v_next := public.email_template_next_version(p_studio_id, p_template_key);
  if v_draft.id is not null then
    update public.studio_email_template_versions
       set version = v_next, content = p_content, branding_override = p_branding_override, created_at = now(), created_by = auth.uid()
     where id = v_draft.id returning * into v_row;
  else
    insert into public.studio_email_template_versions (studio_id, template_key, version, state, source, content, branding_override, created_by)
    values (p_studio_id, p_template_key, v_next, 'draft', 'edit', p_content, p_branding_override, auth.uid())
    returning * into v_row;
  end if;
  return v_row;
end;
$$;

-- Discards the template draft (version 0 = none) and any branding draft, together.
create function public.discard_email_template_draft(p_studio_id uuid, p_template_key text, p_expected_draft_version integer, p_expected_branding_revision bigint)
returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_branding boolean;
begin
  perform public.email_template_guard(p_studio_id, null);
  perform public.email_template_guard(p_studio_id, p_template_key);
  v_branding := public.email_branding_apply_draft(p_studio_id, p_expected_branding_revision, false);
  if p_expected_draft_version > 0 then
    delete from public.studio_email_template_versions
     where studio_id = p_studio_id and template_key = p_template_key and state = 'draft' and version = p_expected_draft_version;
    if not found then raise exception 'This template changed. Refresh and try again' using errcode = 'HN409'; end if;
  elsif not v_branding then
    raise exception 'There is no draft to discard' using errcode = 'HN409';
  end if;
end;
$$;

create function public.email_template_supersede_published(p_studio_id uuid, p_template_key text, p_expected_published_version integer)
returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_published integer;
begin
  select version into v_published from public.studio_email_template_versions
    where studio_id = p_studio_id and template_key = p_template_key and state = 'published';
  if p_expected_published_version is distinct from coalesce(v_published, 0) then
    raise exception 'This template changed. Refresh and try again' using errcode = 'HN409';
  end if;
  update public.studio_email_template_versions set state = 'superseded'
   where studio_id = p_studio_id and template_key = p_template_key and state = 'published';
end;
$$;

-- Publishes the template draft (version 0 = none) and any branding draft in one transaction.
-- Sending needs a published template version, so a first design-only publish also publishes Hone's default wording.
-- Returns the published template version, or NULL when only branding was published over one that already exists.
create function public.publish_email_template_draft(p_studio_id uuid, p_template_key text, p_expected_draft_version integer, p_expected_published_version integer, p_expected_branding_revision bigint)
returns public.studio_email_template_versions
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_row public.studio_email_template_versions; v_branding boolean;
begin
  perform public.email_template_guard(p_studio_id, null);
  perform public.email_template_guard(p_studio_id, p_template_key);
  v_branding := public.email_branding_apply_draft(p_studio_id, p_expected_branding_revision, true);
  if p_expected_draft_version > 0 then
    perform public.email_template_supersede_published(p_studio_id, p_template_key, p_expected_published_version);
    update public.studio_email_template_versions set state = 'published', published_at = now(), published_by = auth.uid()
     where studio_id = p_studio_id and template_key = p_template_key and state = 'draft' and version = p_expected_draft_version
    returning * into v_row;
    if v_row.id is null then raise exception 'This template changed. Refresh and try again' using errcode = 'HN409'; end if;
  elsif not v_branding then
    raise exception 'There is nothing to publish' using errcode = 'HN409';
  elsif not exists (select 1 from public.studio_email_template_versions
                     where studio_id = p_studio_id and template_key = p_template_key and state = 'published') then
    v_row := public.restore_email_template_default(p_studio_id, p_template_key, 0);
  end if;
  return v_row;
end;
$$;

create function public.restore_email_template_default(p_studio_id uuid, p_template_key text, p_expected_published_version integer)
returns public.studio_email_template_versions
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_row public.studio_email_template_versions; v_next integer;
begin
  perform public.email_template_guard(p_studio_id, p_template_key);
  perform public.email_template_supersede_published(p_studio_id, p_template_key, p_expected_published_version);
  v_next := public.email_template_next_version(p_studio_id, p_template_key);
  insert into public.studio_email_template_versions (studio_id, template_key, version, state, source, content, created_by, published_at, published_by)
  values (p_studio_id, p_template_key, v_next, 'published', 'restore_default', null, auth.uid(), now(), auth.uid())
  returning * into v_row;
  return v_row;
end;
$$;

create function public.revert_email_template(p_studio_id uuid, p_template_key text, p_version_id uuid, p_expected_published_version integer)
returns public.studio_email_template_versions
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_from public.studio_email_template_versions; v_row public.studio_email_template_versions; v_next integer;
begin
  perform public.email_template_guard(p_studio_id, p_template_key);
  select * into v_from from public.studio_email_template_versions
    where id = p_version_id and studio_id = p_studio_id and template_key = p_template_key and state <> 'draft';
  if v_from.id is null then raise exception 'That version is not available' using errcode = 'P0002'; end if;
  perform public.email_template_supersede_published(p_studio_id, p_template_key, p_expected_published_version);
  v_next := public.email_template_next_version(p_studio_id, p_template_key);
  insert into public.studio_email_template_versions (studio_id, template_key, version, state, source, content, branding_override, reverted_from, created_by, published_at, published_by)
  values (p_studio_id, p_template_key, v_next, 'published', case when v_from.content is null then 'restore_default' else 'revert' end,
          v_from.content, v_from.branding_override, v_from.id, auth.uid(), now(), auth.uid())
  returning * into v_row;
  return v_row;
end;
$$;

-- Platform activation only (service role, from the admin console). Never self-serve.
create function public.set_studio_email_templates_activation(p_studio_id uuid, p_active boolean)
returns timestamptz
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_at timestamptz;
begin
  update public.studios set email_templates_activated_at = case when p_active then coalesce(email_templates_activated_at, now()) end
   where id = p_studio_id returning email_templates_activated_at into v_at;
  if not found then raise exception 'Studio not found' using errcode = 'P0002'; end if;
  return v_at;
end;
$$;

revoke execute on function public.email_template_guard(uuid, text) from public, anon, authenticated, service_role;
revoke execute on function public.email_template_next_version(uuid, text) from public, anon, authenticated, service_role;
revoke execute on function public.email_template_supersede_published(uuid, text, integer) from public, anon, authenticated, service_role;
revoke execute on function public.email_branding_apply_draft(uuid, bigint, boolean) from public, anon, authenticated, service_role;
revoke execute on function public.save_studio_email_branding(uuid, bigint, jsonb, text) from public, anon, authenticated, service_role;
revoke execute on function public.save_email_template_draft(uuid, text, integer, integer, jsonb, jsonb) from public, anon, authenticated, service_role;
revoke execute on function public.discard_email_template_draft(uuid, text, integer, bigint) from public, anon, authenticated, service_role;
revoke execute on function public.publish_email_template_draft(uuid, text, integer, integer, bigint) from public, anon, authenticated, service_role;
revoke execute on function public.restore_email_template_default(uuid, text, integer) from public, anon, authenticated, service_role;
revoke execute on function public.revert_email_template(uuid, text, uuid, integer) from public, anon, authenticated, service_role;
revoke execute on function public.set_studio_email_templates_activation(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.save_studio_email_branding(uuid, bigint, jsonb, text) to authenticated;
grant execute on function public.save_email_template_draft(uuid, text, integer, integer, jsonb, jsonb) to authenticated;
grant execute on function public.discard_email_template_draft(uuid, text, integer, bigint) to authenticated;
grant execute on function public.publish_email_template_draft(uuid, text, integer, integer, bigint) to authenticated;
grant execute on function public.restore_email_template_default(uuid, text, integer) to authenticated;
grant execute on function public.revert_email_template(uuid, text, uuid, integer) to authenticated;
grant execute on function public.set_studio_email_templates_activation(uuid, boolean) to service_role;

commit;
