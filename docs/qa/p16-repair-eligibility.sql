-- QA-P16 repair eligibility for CHART-P16-01 (read-only). Classifies every
-- live single-area pass whose treatment area has two or more areas.
-- :defect_since is the production deploy time of commit 669cc3646 (OPS supplies it).
--
-- A repair is recommended ONLY with recorded evidence that the pass lost areas:
-- a correction event (0542) on that pass whose old area list held more than one
-- area and contained the current one. The repair restores that recorded list,
-- never the treatment area's set. Without such an event (every save made before
-- 0542 was applied, or an area set widened later with the pass untouched) the
-- pass goes to practitioner review.
with blk as (
  select b.id, b.created_at, b.updated_at,
         array_agg(a.area order by a.display_order, a.area) as block_areas
    from public.session_blocks b
    join public.session_block_areas a on a.session_block_id = b.id
   where b.deleted_at is null
   group by b.id
  having count(*) >= 2
), live as (
  select e.*, row_number() over (partition by e.block_id order by e.created_at, e.id) as pass_no
    from public.electrolysis_entries e
   where e.deleted_at is null
), lost as (
  select distinct on (ev.source_id) ev.source_id as entry_id,
         array(select jsonb_array_elements_text(ev.changes #> '{areas,old,value}')) as recorded_areas
    from public.treatment_reading_change_events ev
   where ev.source_table = 'electrolysis_entries'
     and 'areas' = any(ev.changed_fields)
     and jsonb_typeof(ev.changes #> '{areas,old,value}') = 'array'
     and jsonb_array_length(ev.changes #> '{areas,old,value}') > 1
     and (ev.changes #> '{areas,old,value}') @> (ev.changes #> '{areas,new,value}')
     and ev.occurred_at >= :'defect_since'::timestamptz
   order by ev.source_id, ev.occurred_at desc
)
select e.id as entry_id, e.session_id, e.block_id, e.areas as pass_areas, k.block_areas,
       case
         when e.pass_no > 1                     then 'legitimate_added_pass'
         when e.areas[1] <> k.block_areas[1]    then 'legitimate_other_area'
         when k.updated_at <= e.created_at      then 'not_touched_by_defect'
         when k.updated_at < :'defect_since'::timestamptz then 'saved_before_defect'
         when l.entry_id is not null            then 'repair_recommended'
         else 'needs_practitioner_review'
       end as class,
       case when e.pass_no = 1 and e.areas[1] = k.block_areas[1] and k.updated_at > e.created_at
                 and k.updated_at >= :'defect_since'::timestamptz and l.entry_id is not null
            then l.recorded_areas end as repair_areas
  from live e
  join blk k on k.id = e.block_id
  left join lost l on l.entry_id = e.id
 where cardinality(e.areas) = 1
 order by class, e.session_id, e.block_id;
