-- QA-P16 repair eligibility for CHART-P16-01 (read-only). Classifies every
-- live single-area pass whose treatment area has two or more areas.
-- :defect_since is the production deploy time of commit 669cc3646 (OPS supplies it).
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
)
select e.id as entry_id, e.session_id, e.block_id, e.areas as pass_areas, k.block_areas,
       case
         when e.pass_no > 1                     then 'legitimate_added_pass'
         when e.areas[1] <> k.block_areas[1]    then 'legitimate_other_area'
         when k.updated_at <= e.created_at      then 'not_touched_by_defect'
         when k.updated_at < :'defect_since'::timestamptz then 'saved_before_defect'
         when e.created_at = k.created_at       then 'repair_recommended'
         else 'needs_practitioner_review'
       end as class,
       case when e.pass_no = 1 and e.areas[1] = k.block_areas[1] and k.updated_at > e.created_at
                 and k.updated_at >= :'defect_since'::timestamptz and e.created_at = k.created_at
            then k.block_areas end as repair_areas
  from live e
  join blk k on k.id = e.block_id
 where cardinality(e.areas) = 1
 order by class, e.session_id, e.block_id;
