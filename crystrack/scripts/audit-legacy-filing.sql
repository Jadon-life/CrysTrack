-- Read-only diagnostic for an authorized owner on a backup or isolated replica.
-- Returns counts only. Do not treat a discrepancy as authorization to repair it.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;

WITH owner_savings AS (
  SELECT user_id, sum(CASE coalesce(flow_kind, type::text) WHEN 'saving' THEN amount ELSE -amount END) AS net
  FROM public.money_entries
  WHERE coalesce(flow_kind, type::text) IN ('saving', 'savings_release') GROUP BY user_id
), linked_savings AS (
  SELECT target_id, user_id,
    sum(CASE coalesce(flow_kind, type::text) WHEN 'saving' THEN amount ELSE -amount END) AS net
  FROM public.money_entries
  WHERE target_id IS NOT NULL AND coalesce(flow_kind, type::text) IN ('saving', 'savings_release')
  GROUP BY target_id, user_id
)
SELECT
  (SELECT count(*) FROM owner_savings WHERE net < 0) AS negative_aggregate_savings,
  (SELECT count(*) FROM public.finance_targets t LEFT JOIN linked_savings s
    ON s.target_id = t.id AND s.user_id = t.user_id
    WHERE coalesce(t.current_amount, 0) <> coalesce(s.net, 0)) AS target_balance_disagreements,
  (SELECT count(*) FROM public.money_entries e JOIN public.finance_targets t ON t.id = e.target_id
    WHERE e.user_id <> t.user_id) AS foreign_target_links,
  (SELECT count(*) FROM public.money_entries e JOIN public.wealth_debts d ON d.id = e.debt_id
    WHERE e.user_id <> d.user_id) AS foreign_debt_links,
  (SELECT count(*) FROM public.money_entries e JOIN public.wealth_expected_flows f ON f.id = e.expected_flow_id
    WHERE e.user_id <> f.user_id) AS foreign_forecast_links,
  (SELECT count(*) FROM public.dump_items i JOIN public.money_entries e ON e.id = i.id AND e.user_id = i.user_id
    WHERE e.source = 'dump' AND i.status <> 'confirmed') AS unconfirmed_dump_ledger_rows,
  (SELECT count(*) FROM public.dump_items i WHERE i.status = 'confirmed'
    AND i.created_record_type IN ('money_entry','savings_contribution')
    AND NOT EXISTS (SELECT 1 FROM public.money_entries e WHERE e.id = i.created_record_id AND e.user_id = i.user_id)) AS missing_confirmed_dump_ledger_rows,
  (SELECT count(*) FROM public.dumps d WHERE NOT EXISTS (
    SELECT 1 FROM public.dump_items i WHERE i.dump_id = d.id AND i.user_id = d.user_id)) AS captures_without_owned_cards;

-- The following checks can be run before 0037. Any positive count is a
-- migration review blocker. Do not expose raw IDs or rewrite historic rows.
SELECT 'foreign_dump_item_parent' AS finding, count(*) FROM public.dump_items i
JOIN public.dumps d ON d.id = i.dump_id WHERE d.user_id <> i.user_id
UNION ALL SELECT 'foreign_correction_parent', count(*) FROM public.dump_corrections c
JOIN public.dump_items i ON i.id = c.dump_item_id WHERE i.user_id <> c.user_id
UNION ALL SELECT 'foreign_shadow_score_parent', count(*) FROM public.dump_shadow_scores s
JOIN public.dump_items i ON i.id = s.dump_item_id WHERE i.user_id <> s.user_id;

ROLLBACK;
