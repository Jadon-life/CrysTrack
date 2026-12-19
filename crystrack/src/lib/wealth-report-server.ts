import { buildWealthReport } from './wealth-report';
export async function readWealthReport(client: any, owner: string, withWeek = false) {
  try {
    let { data, error } = await client.rpc('wealth_overview_currency_read', { p_with_week: withWeek });
    if (error?.code === 'PGRST202' || error?.code === '42883') {
      ({ data, error } = await client.rpc(withWeek ? 'wealth_overview_week_read' : 'wealth_overview_read'));
    }
    if (withWeek && (error?.code === 'PGRST202' || error?.code === '42883')) {
      ({ data, error } = await client.rpc('wealth_overview_read'));
    }
    if (error) throw Error('Read failed');
    // Bills count against safe-to-spend. The overview RPC already requires
    // the bill tables, so a failed read here is a real failure, not a
    // missing-feature case: fail closed instead of overstating safe money.
    const [{ data: occurrences, error: occError }, { data: bills, error: billError }] =
      await Promise.all([
        client
          .from('wealth_bill_occurrences')
          .select('id,user_id,bill_id,due_day,expected_amount,status')
          .eq('user_id', owner)
          .eq('status', 'pending')
          .limit(10000),
        client.from('wealth_recurring_bills').select('id,status').eq('user_id', owner).limit(10000),
      ]);
    if (occError || billError) throw Error('Read failed');
    const billStatus = new Map((bills ?? []).map((b: any) => [b.id, b.status]));
    const billOccurrences = (occurrences ?? []).map((o: any) => ({
      id: o.id,
      user_id: o.user_id,
      bill_id: o.bill_id,
      due_day: o.due_day,
      expected_amount: Number(o.expected_amount).toFixed(2),
      status: o.status,
      bill_status: billStatus.get(o.bill_id) ?? 'canceled',
    }));
    const report = buildWealthReport({ ...data, billOccurrences }, owner);
    if (new TextEncoder().encode(JSON.stringify(report)).length > 4194304)
      throw Error('Coverage exceeded');
    return report;
  } catch {
    // Never expose raw RPC or validator output through an AI/API error handler.
    throw Error('Financial read unavailable');
  }
}
export const wealthReadHeaders = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
};
