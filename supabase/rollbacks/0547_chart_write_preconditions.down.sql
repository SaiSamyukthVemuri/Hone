-- DOWN for 0547. Drops the four-argument setters only. The three-argument
-- forms from 0167 and 0178 were never changed and keep working. No data is
-- changed. Roll the application back first: it calls the four-argument forms.
begin;
set local lock_timeout = '5s';
drop function if exists public.set_next_session_note(uuid, uuid, text, text);
drop function if exists public.set_session_performer(uuid, uuid, uuid, uuid);
drop function if exists public.edit_session_started_at(uuid, uuid, timestamptz, timestamptz);
drop function if exists public.set_session_treatment_plan(uuid, uuid, uuid, uuid);
drop function if exists public.set_treatment_image_note(uuid, uuid, text, text);
commit;
