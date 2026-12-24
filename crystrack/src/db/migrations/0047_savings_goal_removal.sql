BEGIN;
-- Owner-scoped DELETE endpoint. Cascading maintenance must run inside a
-- trigger for derived Spend & Save rows, before the parent disappears.
CREATE VIEW public.savings_goal_removals WITH (security_invoker=true) AS
 SELECT id,user_id FROM public.finance_targets WHERE user_id=auth.uid();
REVOKE ALL ON public.savings_goal_removals FROM PUBLIC,anon,authenticated;
GRANT SELECT,DELETE ON public.savings_goal_removals TO authenticated;

CREATE FUNCTION public.remove_savings_goal() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  uid uuid:=auth.uid();
  goal public.finance_targets;
  zone text;
BEGIN
  IF uid IS NULL OR OLD.user_id IS DISTINCT FROM uid THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(uid::text,7));
  SELECT * INTO goal FROM public.finance_targets
    WHERE id=OLD.id AND user_id=uid FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT coalesce(current_timezone,timezone) INTO zone FROM public.profiles WHERE user_id=uid;
  -- Older installations have neither locked_until nor wealth_settings.
  IF (to_jsonb(goal)->>'locked_until')::date > (now() AT TIME ZONE coalesce(zone,'UTC'))::date THEN
    RAISE EXCEPTION 'Protected savings target' USING ERRCODE='23514';
  END IF;
  IF to_regclass('public.wealth_settings') IS NOT NULL THEN
    IF EXISTS(SELECT FROM public.wealth_settings WHERE user_id=uid AND target_id=goal.id) THEN
      RAISE EXCEPTION 'Change the Spend & Save target first' USING ERRCODE='PT409';
    END IF;
  END IF;

  -- Reverse releases before contributions. One statement lets AFTER guards
  -- see the final general savings balance. Only wealth_guard changes balances.
  WITH releases AS (
    UPDATE public.money_entries SET target_id=NULL
      WHERE user_id=uid AND target_id=goal.id AND flow_kind='savings_release'
      RETURNING id
  )
  UPDATE public.money_entries SET target_id=NULL
    WHERE user_id=uid AND target_id=goal.id AND flow_kind IS DISTINCT FROM 'savings_release'
      AND (SELECT count(*) FROM releases)>=0;
  IF EXISTS(SELECT FROM public.money_entries WHERE user_id=uid AND target_id=goal.id) THEN
    RAISE EXCEPTION 'Savings entries still linked' USING ERRCODE='23503';
  END IF;
  -- FK restrictions and the original delete guard remain authoritative.
  DELETE FROM public.finance_targets WHERE user_id=uid AND id=goal.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deletion refused' USING ERRCODE='42501'; END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.remove_savings_goal() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER remove_savings_goal INSTEAD OF DELETE ON public.savings_goal_removals
  FOR EACH ROW EXECUTE FUNCTION public.remove_savings_goal();
COMMIT;
