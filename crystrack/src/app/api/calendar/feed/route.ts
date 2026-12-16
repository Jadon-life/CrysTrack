import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';

// Calendar money/tentative feed: pending bill occurrences, active expected
// flows with a date, and tentative dump items (impromptu Nigerian dates are
// shown as tentative, never as firm deadlines). Each source degrades to an
// empty list with available=false when its migration is not applied yet,
// instead of breaking the whole calendar.
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };

export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const [occurrences, bills, expected, tentative] = await Promise.all([
    supabase
      .from('wealth_bill_occurrences')
      .select('id,bill_id,due_day,title,expected_amount,status')
      .eq('user_id', user.id)
      .eq('status', 'pending')
      .order('due_day')
      .limit(500),
    supabase.from('wealth_recurring_bills').select('id,status').eq('user_id', user.id).limit(500),
    supabase
      .from('wealth_expected_flows')
      .select('id,title,direction,amount_min,expected_on,frequency')
      .eq('user_id', user.id)
      .eq('status', 'active')
      .not('expected_on', 'is', null)
      .order('expected_on')
      .limit(500),
    supabase
      .from('dump_items')
      .select('id,title,course_code,event_date,date_certainty,proposed_type,final_type,status')
      .eq('user_id', user.id)
      .eq('date_certainty', 'tentative')
      .not('event_date', 'is', null)
      .in('status', ['proposed', 'needs_review', 'confirmed'])
      .order('event_date')
      .limit(500),
  ]);

  const activeBills = new Set((bills.data ?? []).filter((b) => b.status === 'active').map((b) => b.id));
  return NextResponse.json(
    {
      bills: (occurrences.data ?? [])
        .filter((o) => activeBills.has(o.bill_id))
        .map((o) => ({
          id: o.id,
          title: o.title,
          day: o.due_day,
          amount: Number(o.expected_amount),
        })),
      expected: (expected.data ?? []).map((f) => ({
        id: f.id,
        title: f.title,
        direction: f.direction,
        amount: Number(f.amount_min),
        expectedOn: f.expected_on,
        frequency: f.frequency,
      })),
      tentative: (tentative.data ?? []).filter((t) => (t.final_type ?? t.proposed_type) !== 'assignment').map((t) => ({
        id: t.id,
        title: t.course_code ? `${t.title} (${t.course_code})` : t.title,
        day: t.event_date,
        type: t.final_type ?? t.proposed_type,
      })),
      available: {
        bills: !occurrences.error && !bills.error,
        expected: !expected.error,
        tentative: !tentative.error,
      },
    },
    noStore,
  );
}
