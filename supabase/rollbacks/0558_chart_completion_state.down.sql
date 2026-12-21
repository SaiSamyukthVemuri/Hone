-- Rollback for 0558. Refuses, changing nothing, once any chart has been completed or any chart event recorded:
-- dropping them would erase clinical workflow history.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.sessions where chart_completed_at is not null)
     or exists (select 1 from public.session_chart_events) then
    raise exception '0558 rollback refused: chart completion history exists; keep 0558 and fix forward'
      using errcode = 'object_in_use';
  end if;
end;
$$;

drop trigger if exists sessions_note_chart_edit on public.sessions;
drop trigger if exists session_blocks_note_chart_edit on public.session_blocks;
drop trigger if exists session_block_areas_note_chart_edit on public.session_block_areas;
drop trigger if exists electrolysis_entries_note_chart_edit on public.electrolysis_entries;
drop trigger if exists laser_entries_note_chart_edit on public.laser_entries;
drop trigger if exists treatment_images_note_chart_edit on public.treatment_images;
drop trigger if exists treatment_setup_readings_note_chart_edit on public.treatment_setup_readings;

drop function public.complete_session_chart(uuid);
drop function public.reopen_session_chart(uuid, text);
drop function public.note_chart_edited_after_completion();

drop table public.session_chart_events;
drop function public.refuse_session_chart_event_change();

alter table public.sessions
  drop column chart_completed_at,
  drop column chart_completed_by,
  drop column chart_completion_tracked;

commit;
