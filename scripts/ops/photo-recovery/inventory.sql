-- On an authorized isolated recovery database only. Run with psql -XAtq -v studio=...
-- The single JSON result is sensitive. Send it straight to the local verifier.
BEGIN READ ONLY;
WITH inventory AS (
  SELECT studio_id, client_id, storage_bucket, storage_path, size_bytes AS bytes,
    CASE WHEN deleted_at IS NULL THEN 'active' ELSE 'archived' END AS state
  FROM public.treatment_images WHERE studio_id = :'studio'::uuid
  UNION ALL
  SELECT studio_id, client_id, storage_bucket, storage_path, byte_size, 'portrait'
  FROM public.client_id_photos WHERE studio_id = :'studio'::uuid
  UNION ALL
  SELECT studio_id, NULL::uuid, storage_bucket, storage_path, NULL::bigint,
    CASE WHEN reservation THEN 'reserved' ELSE 'purge' END
  FROM public.client_id_photo_pending_object_deletions WHERE studio_id = :'studio'::uuid
)
SELECT json_build_object('studio', :'studio'::uuid, 'count', count(*),
  'rows', coalesce(json_agg(inventory), '[]'::json))
FROM inventory;
COMMIT;
