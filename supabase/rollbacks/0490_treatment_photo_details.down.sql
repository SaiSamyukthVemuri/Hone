-- The captured metadata is part of the client record. Keep it if the application has already written it.
begin;
set local lock_timeout = '5s';
lock table public.treatment_images, public.treatment_photo_gallery_details in access exclusive mode;
do $$
begin
  if exists (select 1 from public.treatment_images where photo_title is not null or photo_area is not null
    or photo_side is not null or photo_taken_on is not null or gallery_stage is not null)
    or exists (select 1 from public.treatment_photo_gallery_details) then
    raise exception '0490 rollback: photo details exist; roll back the application and keep the schema.' using errcode = '55000';
  end if;
end;
$$;
drop function public.create_treatment_image_with_details(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,text,text,text,date,text);
drop function public.set_treatment_image_details(uuid,uuid,text,text,text,text,date,text);
drop table public.treatment_photo_gallery_details;
alter table public.treatment_images
  drop column photo_title, drop column photo_area, drop column photo_side, drop column photo_taken_on, drop column gallery_stage;
commit;
