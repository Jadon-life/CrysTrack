import { localSql } from '../scripts/local-supabase.mjs';

export function financeFingerprint() {
  return localSql(['money_entries', 'finance_targets', 'wealth_debts', 'wealth_expected_flows']
    .map(table => `SELECT count(*), md5(coalesce(string_agg(to_jsonb(t)::text, ',' ORDER BY id), '')) FROM public.${table} t;`)
    .join('\n'));
}
