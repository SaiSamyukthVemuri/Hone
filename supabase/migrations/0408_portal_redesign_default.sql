-- The redesigned client portal becomes the default. A null published copy now means "never
-- published" (clients see the default new portal), so an owner's choice of the classic portal
-- is stored in its own column. No client, session or link changes.
begin;
set local lock_timeout = '5s';

alter table public.studio_portal_presentations
  add column if not exists classic boolean not null default false;
-- Before this migration every row without a published copy showed its clients the classic
-- portal. Keep what those clients see.
update public.studio_portal_presentations set classic = true where published is null and not classic;
-- Classic and a published copy are exclusive: switching to classic clears the published copy.
alter table public.studio_portal_presentations
  drop constraint if exists studio_portal_presentations_classic_unpublished;
alter table public.studio_portal_presentations
  add constraint studio_portal_presentations_classic_unpublished check (not classic or published is null);
-- The portal renderer may read the switch; drafts stay unreadable to service_role.
grant select (classic) on public.studio_portal_presentations to service_role;

-- Same signature and checks as 0398. Changes: publish clears classic; classic sets it and keeps
-- the draft; classic at revision 0 inserts the owner's current draft (validated as a save) so an
-- owner who never saved can still choose the classic portal. Save never changes classic.
create or replace function public.edit_studio_portal_presentation(
  p_studio_id uuid, p_revision integer, p_operation text, p_draft jsonb default null
) returns integer
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  next_revision integer;
begin
  -- Lock the active membership against concurrent demotion or retirement until the write commits.
  perform 1 from public.practitioners p
    where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.role = 'owner' and p.active
    for share;
  if not found then raise exception 'Owner access required' using errcode = '42501'; end if;

  if p_operation is null or p_operation not in ('save', 'publish', 'classic')
     or p_revision is null or p_revision < 0 then
    raise exception 'Invalid portal change' using errcode = '22023';
  end if;
  if p_operation = 'save' or (p_operation = 'classic' and p_revision = 0) then
    if p_draft is null or jsonb_typeof(p_draft) <> 'object' or octet_length(p_draft::text) > 32768
       or (jsonb_typeof(p_draft->'ownerName') = 'string' and length(p_draft->>'ownerName') <= 80) is not true
       or (jsonb_typeof(p_draft->'welcomeHeading') = 'string' and length(p_draft->>'welcomeHeading') <= 120 and length(btrim(p_draft->>'welcomeHeading')) > 0) is not true
       or (jsonb_typeof(p_draft->'welcomeMessage') = 'string' and length(p_draft->>'welcomeMessage') <= 600) is not true
       or jsonb_typeof(p_draft->'sections') is distinct from 'array' then
      raise exception 'Invalid portal copy' using errcode = '22023';
    end if;
    if jsonb_array_length(p_draft->'sections') <> 6
       or (select count(distinct s->>'id') from jsonb_array_elements(p_draft->'sections') s) <> 6
       or exists (select 1 from jsonb_array_elements(p_draft->'sections') s where
         (s->>'id' in ('appointments','tasks','booking','care','records','payment') and
          jsonb_typeof(s->'visible') = 'boolean' and jsonb_typeof(s->'title') = 'string' and
          length(s->>'title') <= 120 and length(btrim(s->>'title')) > 0 and jsonb_typeof(s->'description') = 'string'
          and length(s->>'description') <= 600) is not true) then
      raise exception 'Invalid portal sections' using errcode = '22023';
    end if;
  elsif p_draft is not null then
    raise exception 'Unexpected draft' using errcode = '22023';
  end if;

  if p_revision = 0 and p_operation in ('save', 'classic') then
    insert into public.studio_portal_presentations(studio_id, revision, draft, classic)
      values (p_studio_id, 1, p_draft, p_operation = 'classic') on conflict (studio_id) do nothing
      returning revision into next_revision;
  else
    update public.studio_portal_presentations
       set draft = case when p_operation = 'save' then p_draft else draft end,
           published = case p_operation when 'publish' then draft when 'classic' then null else published end,
           classic = case p_operation when 'publish' then false when 'classic' then true else classic end,
           revision = revision + 1
     where studio_id = p_studio_id and revision = p_revision
     returning revision into next_revision;
  end if;
  if next_revision is null then
    raise exception 'The portal settings have changed' using errcode = '40001';
  end if;
  return next_revision;
end;
$$;
revoke all on function public.edit_studio_portal_presentation(uuid,integer,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.edit_studio_portal_presentation(uuid,integer,text,jsonb) to authenticated;
commit;
