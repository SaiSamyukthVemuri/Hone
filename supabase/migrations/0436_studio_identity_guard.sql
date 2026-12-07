-- 0436: studio booking links and names that belong to Hone (AUD1878-04).
--
-- With paid self-serve signup (#1878) any buyer becomes a studio owner, and an owner can write `studios.slug` and
-- `studios.name` straight through the Data API ("studios: owners update", 0001), skipping the app's checks. This adds
-- the rules to the table itself:
--   1. studios_slug_format_ck: a slug is lowercase letters, digits and inner hyphens, 1-64 characters (the app's
--      STUDIO_SLUG_RE). Read-only production count on 7 Dec: 0 of 9 rows outside it, so it is added validated; a
--      NOT VALID then VALIDATE pair in one transaction would hold the same lock for the same scan.
--   2. studios_identity_guard: a slug written or changed must not be a reserved word or start with 'hone-', and a
--      name written or changed must not be "Hone" or start with the word Hone (after folding fullwidth, invisible, bidi
--      and variation-selector characters and Cyrillic/Greek lookalike letters). A trigger, not a CHECK, because it must
--      judge only NEW values: production
--      had 1 older studio whose slug and name already read as Hone's on 7 Dec, and a CHECK would refuse every later
--      save of that row (timezone, email settings). That row keeps its values until it is renamed.
-- The app copy is lib/studios/reserved-identity.ts; tests/lib/studios/reserved-identity.test.ts pins the two together.
-- Every writer meets the rule, including security definer commands (the paid-signup provisioning inserts the name the
-- buyer typed), so there is deliberately no role exemption.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.studios') is null
     or not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'studios' and column_name = 'slug') then
    raise exception '0436: public.studios.slug is missing' using errcode = 'check_violation';
  end if;
  if exists (select 1 from pg_constraint where conname = 'studios_slug_format_ck')
     or to_regprocedure('public.hone_studio_slug_is_reserved(text)') is not null
     or to_regprocedure('public.hone_studio_name_is_reserved(text)') is not null
     or to_regprocedure('public.studios_identity_guard()') is not null then
    raise exception '0436: a studio identity object already exists' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.studios
  add constraint studios_slug_format_ck check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$');

create function public.hone_studio_slug_is_reserved(p_slug text) returns boolean
language sql immutable set search_path = '' as $$
  select p_slug = any (array[
    -- reserved-slugs:begin
    'about', 'abuse', 'accept-invitation', 'account', 'accounts', 'admin', 'api', 'app',
    'assets', 'auth', 'billing', 'blog', 'book', 'calendar', 'calendar-feed', 'cancel',
    'cdn', 'checkout', 'clients', 'contact', 'dashboard', 'data', 'demo', 'desk',
    'docs', 'electrolysis-software', 'email', 'features', 'financials', 'getting-started', 'help', 'hone',
    'hostmaster', 'ingest', 'intake', 'invitation', 'invoice', 'invoices', 'legal', 'login',
    'logout', 'mail', 'manage', 'monitoring', 'no-access', 'no-reply', 'noreply', 'notifications',
    'official', 'open-studio', 'pay', 'payments', 'portal', 'postmaster', 'pricing', 'privacy',
    'records', 'reschedule', 'resources', 'root', 'safety', 'security', 'settings', 'sign-in',
    'sign-up', 'signin', 'signup', 'sms-consent', 'sms-terms', 'staff', 'static', 'status',
    'stripe', 'subscription-paused', 'support', 'system', 'team', 'terms', 'trust', 'verify',
    'waitlist', 'webmaster', 'www'
    -- reserved-slugs:end
  ]::text[]) or p_slug like 'hone-%';
$$;

create function public.hone_studio_name_is_reserved(p_name text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  s text;
begin
  if p_name is null then return false; end if;
  s := regexp_replace(p_name, '[\u00AD\u034F\u061C\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFE00-\uFE0F\uFEFF\U000E0000-\U000E007F\U000E0100-\U000E01EF]', '', 'g');
  s := normalize(s, NFKC);
  -- Cyrillic and Greek letters drawn like h, o, n, e; both cases, because lower() does not fold them under C collation.
  s := translate(s, 'НҺһнΗηОоΟοΝνЕеΕε', 'hhhhhhoooonneeee');
  s := lower(s);
  s := regexp_replace(s, '^[^a-z0-9]+', '');
  return s ~ '^hone([^a-z0-9]|$)';
end;
$$;

create function public.studios_identity_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.slug is not null and (tg_op = 'INSERT' or new.slug is distinct from old.slug)
     and public.hone_studio_slug_is_reserved(new.slug) then
    raise exception 'studio_slug_reserved' using errcode = 'check_violation';
  end if;
  if (tg_op = 'INSERT' or new.name is distinct from old.name) and public.hone_studio_name_is_reserved(new.name) then
    raise exception 'studio_name_reserved' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger studios_identity_guard
  before insert or update of slug, name on public.studios
  for each row execute function public.studios_identity_guard();

revoke all on function public.hone_studio_slug_is_reserved(text) from public, anon, authenticated, service_role;
revoke all on function public.hone_studio_name_is_reserved(text) from public, anon, authenticated, service_role;
revoke all on function public.studios_identity_guard() from public, anon, authenticated, service_role;

comment on constraint studios_slug_format_ck on public.studios is
  'Booking slug shape: lowercase letters, digits and inner hyphens, 1-64 characters (0436, AUD1878-04).';
comment on function public.hone_studio_slug_is_reserved(text) is
  'True for a booking slug that belongs to Hone: a reserved word or the hone- prefix. Mirrors lib/studios/reserved-identity.ts (0436).';
comment on function public.hone_studio_name_is_reserved(text) is
  'True for a studio name that is Hone or starts with the word Hone, after folding lookalike letters (0436).';
comment on function public.studios_identity_guard() is
  'Refuses a reserved slug or name when it is written or changed; existing values are left alone (0436, AUD1878-04).';

commit;
