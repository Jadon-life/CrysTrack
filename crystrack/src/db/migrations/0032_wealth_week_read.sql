-- Local candidate. Extends the verified read in the same MVCC snapshot.
BEGIN;

CREATE FUNCTION public.wealth_overview_week_read() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  snapshot jsonb := public.wealth_overview_read();
  owner_id uuid := auth.uid();
  today date := (snapshot->>'today')::date;
  zone text := snapshot->>'timezone';
  week jsonb;
BEGIN
  WITH recent AS MATERIALIZED (
    SELECT e.*, (e.date AT TIME ZONE zone)::date AS local_day,
      coalesce(e.flow_kind, e.type::text) AS kind
    FROM public.money_entries e
    WHERE e.user_id = owner_id AND e.date >= (today - 6)::timestamp AT TIME ZONE zone
      AND e.date < (today + 1)::timestamp AT TIME ZONE zone
  ), daily AS (
    SELECT today - 6 + i AS day, count(r.id) AS count,
      coalesce(sum(r.amount) FILTER (WHERE r.kind = 'income'), 0) AS income,
      coalesce(sum(r.amount) FILTER (WHERE r.kind = 'expense'), 0) AS expense,
      coalesce(sum(r.amount) FILTER (WHERE r.kind = 'saving'), 0) AS saving,
      coalesce(sum(CASE
        WHEN r.kind IN ('income','borrow','receivable_repayment','savings_release') THEN r.amount
        WHEN r.kind IN ('expense','saving','lend','liability_repayment') THEN -r.amount
        ELSE 0 END), 0) AS movement
    FROM generate_series(0, 6) AS i
    LEFT JOIN recent r ON r.local_day = today - 6 + i
    GROUP BY 1
  )
  SELECT jsonb_build_object(
    'days', (SELECT jsonb_agg(jsonb_build_object('day', day, 'count', count,
      'income', income::text, 'expense', expense::text, 'saving', saving::text, 'movement', movement::text)
      ORDER BY day) FROM daily),
    'entries', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'user_id', user_id,
      'date', date, 'type', type, 'flow_kind', flow_kind, 'amount', amount::text, 'source', source, 'category', category)
      ORDER BY date DESC, id DESC)
      FROM (SELECT * FROM recent ORDER BY date DESC, id DESC LIMIT 100) display_rows), '[]'::jsonb)
  ) INTO week;

  RETURN snapshot || jsonb_build_object('week', week);
END;
$$;
REVOKE ALL ON FUNCTION public.wealth_overview_week_read() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.wealth_overview_week_read() TO authenticated;

COMMIT;
