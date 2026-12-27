WITH period AS (
  SELECT date_trunc('month', now() AT TIME ZONE 'UTC') AS finish
), approved AS (
  SELECT r.studio_id, s.timezone, p.finish
  FROM jsonb_to_recordset($1::jsonb) AS r(
    studio_id uuid, authorized_from date, authorized_until date, opted_in boolean
  )
  JOIN public.studios s ON s.id = r.studio_id
  CROSS JOIN period p
  WHERE now() AT TIME ZONE 'UTC' >= p.finish + interval '48 hours'
  GROUP BY r.studio_id, s.timezone, p.finish
  HAVING count(*) = 1
     AND bool_and(r.opted_in IS TRUE
       AND r.authorized_from <= (p.finish - interval '1 month')::date
       AND r.authorized_until >= (p.finish + interval '1 month')::date)
), rates AS (
  SELECT s.studio_id,
    100.0 * count(*) FILTER (WHERE a.status = 'completed') / count(*) AS completed,
    100.0 * count(*) FILTER (WHERE a.status = 'cancelled') / count(*) AS cancelled,
    100.0 * count(*) FILTER (WHERE a.status = 'no_show') / count(*) AS no_show
  FROM approved s
  JOIN public.appointments a ON a.studio_id = s.studio_id
   AND a.starts_at >= ((s.finish - interval '1 month') AT TIME ZONE s.timezone)
   AND a.starts_at < (s.finish AT TIME ZONE s.timezone)
  WHERE a.status IN ('completed', 'cancelled', 'no_show')
  GROUP BY s.studio_id
  HAVING count(*) >= 50 AND count(DISTINCT a.client_id) >= 20
)
SELECT jsonb_build_object(
  'version', 1,
  'month', (SELECT to_char(finish - interval '1 month', 'YYYY-MM') FROM period),
  'completed', 5 * round((percentile_cont(0.5) WITHIN GROUP (ORDER BY completed))::numeric / 5),
  'cancelled', 5 * round((percentile_cont(0.5) WITHIN GROUP (ORDER BY cancelled))::numeric / 5),
  'no_show', 5 * round((percentile_cont(0.5) WITHIN GROUP (ORDER BY no_show))::numeric / 5)
) AS snapshot
FROM rates
HAVING count(*) >= 20;
