import { createHash } from 'node:crypto';
import { interpret, filingError } from '@/lib/dump/decide';
import { modelWeights } from '@/lib/dump-shadow';
import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  applyScoredDump, scoreProposal, stateFromRow, stateToRow, type DumpTruth,
} from '@/lib/dump-shadow';
import type { DumpItemType } from '@/lib/dump-sorter';
import { resolveLocalDeadline } from '@/lib/assignments';

// Confirm/correct one dump proposal. Created records reuse the dump item's
// UUID as their id, so confirming twice (or a network retry) can never
// double-create a money record. Corrections are logged as training data.
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };

type DumpSupabaseClient = Awaited<ReturnType<typeof createClient>>;

// A filing marker has no lease owner or expiry in the existing schema. A
// timestamp alone cannot prove that a slow request is no longer active, so
// these checks only reconcile visible destinations; they never clear a marker.
async function reservedDestinations(
  supabase: DumpSupabaseClient,
  userId: string,
  itemId: string,
  categories: string[],
) {
  const checks = await Promise.all([
    supabase.from('money_entries').select('id').eq('id', itemId).eq('user_id', userId).maybeSingle(),
    supabase.from('goals').select('id').eq('id', itemId).eq('user_id', userId).maybeSingle(),
    supabase.from('assignments').select('id').eq('id', itemId).eq('user_id', userId).maybeSingle(),
    supabase.from('recurring_tasks').select('id').eq('id', itemId).eq('user_id', userId).maybeSingle(),
    supabase.from('notes').select('id').eq('id', itemId).eq('user_id', userId).maybeSingle(),
    supabase.from('wealth_recurring_bills').select('id').eq('id', itemId).eq('user_id', userId).maybeSingle(),
    supabase.from('wealth_expected_flows').select('id').eq('id', itemId).eq('user_id', userId).maybeSingle(),
    supabase.from('wealth_debts').select('id').eq('user_id', userId).like('note', `From dump ${itemId}%`).maybeSingle(),
    ...categories.map(category => supabase.from('wealth_monthly_budgets').select('id')
      .eq('user_id', userId).eq('month', `${new Date().toISOString().slice(0, 7)}-01`)
      .eq('category', category).maybeSingle()),
  ]);
  const failed = checks.find(check => check.error);
  if (failed?.error) return { destinations: [] as string[], error: failed.error };
  return {
    destinations: checks.flatMap((check, index) => check.data ? [
      ['money entry', 'goal', 'assignment', 'task', 'note', 'recurring bill', 'expected flow', 'debt'][index]
        ?? `budget (${categories[index - 8]})`,
    ] : []),
    error: null,
  };
}

const schema = z
  .object({
    action: z.enum(['confirm', 'dismiss']),
    correctedType: z.enum(['task', 'assignment', 'expense', 'income', 'goal', 'note', 'bill', 'budget', 'expected', 'debt']).optional(),
    counterparty: z.string().trim().min(1).max(255).optional(),
    title: z.string().trim().min(1).max(255).optional(),
    amount: z.number().positive().max(100_000_000).nullable().optional(),
    courseCode: z.string().trim().min(1).max(20).optional(),
    eventDate: z.string().date().nullable().optional(),
    dateRole: z.enum(['deadline','scheduled']).optional(),
    dateCertainty: z.enum(['confirmed', 'tentative', 'unknown']).optional(),
    category: z.string().trim().min(1).max(80).optional(),
    frequency: z.enum(['one_off', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'irregular']).optional(),
    weekday: z.number().int().min(0).max(6).optional(),
    debtKind: z.enum(['liability', 'receivable']).optional(),
    direction: z.enum(['income', 'expense']).optional(),
    wealthCategory: z.string().trim().min(1).max(80).optional(),
    venue: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid item.' }, { status: 400 });
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Review the correction and try again.' }, { status: 400 });

  const { data: item, error: itemError } = await supabase
    .from('dump_items')
    .select('*')
    .eq('id', id)
    .eq('user_id', user.id)
    .maybeSingle();
  if (itemError) return NextResponse.json({ error: 'Dump brain storage is not set up yet.' }, { status: 503, ...noStore });
  if (!item) return NextResponse.json({ error: 'Item not found.' }, { status: 404 });
  const recordingFirmDate = item.status === 'confirmed' &&
    item.created_record_type === 'dump_item_watchlist' && item.final_type === 'assignment' &&
    parsed.data.action === 'confirm' && parsed.data.dateCertainty === 'confirmed' &&
    Boolean(parsed.data.eventDate) && (!parsed.data.correctedType || parsed.data.correctedType === 'assignment');
  if (item.status === 'dismissed' && parsed.data.action === 'confirm') {
    return NextResponse.json({ error: 'This item was cancelled and cannot be filed.' }, { status: 409, ...noStore });
  }
  if (item.status === 'confirmed' && parsed.data.action === 'dismiss') {
    return NextResponse.json({ error: 'This item was already confirmed and cannot be cancelled.' }, { status: 409, ...noStore });
  }
  if (!recordingFirmDate && (item.status === 'confirmed' || item.status === 'dismissed')) {
    if (item.final_type === 'task' && item.event_date && item.extracted?.dateRole && (
      parsed.data.action !== 'confirm' || (parsed.data.correctedType && parsed.data.correctedType !== 'task') ||
      (parsed.data.title !== undefined && parsed.data.title !== item.title) ||
      (parsed.data.eventDate !== undefined && parsed.data.eventDate !== item.event_date) ||
      (parsed.data.dateRole && parsed.data.dateRole !== item.extracted.dateRole) ||
      (parsed.data.dateCertainty && parsed.data.dateCertainty !== item.date_certainty)
    )) return NextResponse.json({ error: 'Task already filed with different details.' }, { status: 409, ...noStore });
    const extracted = { ...item.extracted };
    delete extracted.shadow;
    return NextResponse.json({ item: { ...item, extracted }, replayed: true }, noStore);
  }

  if (parsed.data.action === 'dismiss') {
    const { data: updated, error: dismissError } = await supabase
      .from('dump_items')
      .update({ status: 'dismissed', reviewed_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', user.id)
      .is('created_record_type', null)
      .in('status', ['proposed', 'needs_review'])
      .select('*')
      .maybeSingle();
    if (dismissError || !updated) return NextResponse.json({ error: 'Could not cancel this item. Refresh and retry.' }, { status: 409, ...noStore });
    return NextResponse.json({ item: updated }, noStore);
  }

  // Always-ask cards must be answered explicitly; no default filing.
  if (item.extracted?.question && !parsed.data.correctedType && !recordingFirmDate) {
    return NextResponse.json({ error: item.extracted.question }, { status: 400 });
  }
  const semantic = item.extracted?.semantic;
  if (semantic && !recordingFirmDate) {
    const {data: parent} = await supabase.from('dumps').select('raw_text')
      .eq('id', item.dump_id).eq('user_id', user.id).maybeSingle();
    const capture = new Date(semantic.capturedAt);
    if (!parent || !Number.isFinite(capture.getTime())) return NextResponse.json({error:'Cannot verify capture.'},{status:409});
    const original = interpret(parent.raw_text, capture, [], {
      timezone:semantic.timezone, model:modelWeights(semantic.model) ?? undefined,
    }).cards[item.position];
    if (!original || original.raw !== item.raw_segment || original.semantic.role !== semantic.role ||
        original.currency !== item.currency)
      return NextResponse.json({error:'The original capture no longer matches this card.'},{status:409});
    const reason = filingError(original, {...parsed.data, correctedType:parsed.data.correctedType ?? item.proposed_type});
    if (reason) return NextResponse.json({error:reason},{status:409,...noStore});
  }
  const finalType = recordingFirmDate ? 'assignment' : parsed.data.correctedType ?? item.proposed_type;
  const title = parsed.data.title ?? item.title;
  const amount = parsed.data.amount !== undefined ? parsed.data.amount : (item.amount != null ? Number(item.amount) : null);
  // Corrected fields win for filing too, not only for the training record.
  const proposedSnapshot = {
    rawSegment: item.raw_segment, type: item.proposed_type, title: item.title,
    amount: item.amount != null ? Number(item.amount) : null, currency: item.currency ?? null,
    courseCode: item.course_code ?? null, eventDate: item.event_date ?? null,
    dateCertainty: item.date_certainty, confidence: Number(item.confidence),
    category: item.extracted?.category ?? null, frequency: item.extracted?.frequency ?? null,
    weekday: item.extracted?.weekday ?? null, counterparty: item.extracted?.counterparty ?? null,
    debtKind: item.extracted?.debtKind ?? null, direction: item.extracted?.direction ?? null,
    wealthCategory: item.extracted?.wealthCategory ?? null, venue: item.extracted?.venue ?? null,
    durationHours: item.extracted?.durationHours ?? null, reasons: item.reasons ?? [],
    question: item.extracted?.question ?? null,
  };
  item.course_code = parsed.data.courseCode ?? item.course_code;
  item.event_date = parsed.data.eventDate !== undefined ? parsed.data.eventDate : item.event_date;
  item.date_certainty = item.event_date ? (parsed.data.dateCertainty ?? item.date_certainty) : 'unknown';
  item.extracted = {
    ...(item.extracted ?? {}),
    ...(parsed.data.category ? { category: parsed.data.category } : {}),
    ...(parsed.data.frequency ? { frequency: parsed.data.frequency } : {}),
    ...(parsed.data.weekday != null ? { weekday: parsed.data.weekday } : {}),
    ...(parsed.data.counterparty ? { counterparty: parsed.data.counterparty } : {}),
    ...(parsed.data.debtKind ? { debtKind: parsed.data.debtKind } : {}),
    ...(parsed.data.direction ? { direction: parsed.data.direction } : {}),
    ...(parsed.data.wealthCategory ? { wealthCategory: parsed.data.wealthCategory } : {}),
    ...(parsed.data.venue ? { venue: parsed.data.venue } : {}),
  };

  let filedTask: typeof item | undefined;
  const separateTask = finalType === 'task' && item.event_date &&
    (!item.extracted.frequency || item.extracted.frequency === 'one_off') &&
    (item.date_certainty === 'confirmed' || item.date_certainty === 'tentative');
  if (finalType === 'task') item.extracted.dateRole = parsed.data.dateRole ?? item.extracted.dateRole ?? 'scheduled';
  let createdRecordType: string | null = null;
  let createdRecordId: string | null = null;
  let note: string | null = null;

  // The Wealth ledger stores NGN, not a mixture of currencies. Never file
  // an extracted foreign-currency amount as though it were naira.
  const moneyFiling = ['expense', 'income', 'bill', 'budget', 'expected', 'debt'].includes(finalType)
    || (finalType === 'goal' && item.extracted?.category === 'savings');
  if (moneyFiling && item.currency && item.currency !== 'NGN') {
    return NextResponse.json({ error: 'This amount is in a foreign currency. Keep it waiting and use the Wealth currency-aware entry flow; it cannot be safely filed as naira.' }, { status: 400, ...noStore });
  }
  if (moneyFiling && (amount == null || !Number.isFinite(amount) || amount <= 0)) {
    return NextResponse.json({ error: 'Add a valid positive amount before confirming money.' }, { status: 400, ...noStore });
  }

  // Reserve the pending card once across every destination. Existing markers
  // cannot be reclaimed: this schema has no lease/expiry that proves the
  // previous request is no longer active.
  if (semantic && !recordingFirmDate) {
    const claim = 'filing-' + createHash('sha256').update(JSON.stringify(parsed.data)).digest('hex');
    const categories = [...new Set([item.extracted?.wealthCategory ?? 'Other', parsed.data.wealthCategory ?? 'Other'])];
    if (item.created_record_type !== null) {
      const { destinations, error } = await reservedDestinations(supabase, user.id, id, categories);
      if (error) return NextResponse.json({error:'Could not reconcile the previous filing. Refresh and retry.'},{status:503,...noStore});
      const detail = destinations.length
        ? ` Existing destination: ${destinations.join(', ')}.`
        : ' No destination record is visible.';
      return NextResponse.json({error:`A filing reservation already exists and cannot be safely reclaimed without an expiry record.${detail}`},{status:409,...noStore});
    }
    const {data:reserved,error:reserveError} = await supabase.from('dump_items').update({created_record_type:claim})
      .eq('id',id).eq('user_id',user.id).in('status',['proposed','needs_review'])
      .is('created_record_type',null).select('id').maybeSingle();
    if (reserveError) return NextResponse.json({error:'Could not reserve this filing. Refresh and retry.'},{status:503,...noStore});
    if (!reserved) {
      const {data:latest,error:readError} = await supabase.from('dump_items').select('status,created_record_type')
        .eq('id',id).eq('user_id',user.id).maybeSingle();
      if (readError) return NextResponse.json({error:'Could not verify the filing reservation. Refresh and retry.'},{status:503,...noStore});
      if (latest?.created_record_type) {
        const {destinations,error} = await reservedDestinations(supabase,user.id,id,categories);
        if (error) return NextResponse.json({error:'Could not reconcile the previous filing. Refresh and retry.'},{status:503,...noStore});
        const detail = destinations.length ? ` Existing destination: ${destinations.join(', ')}.` : ' No destination record is visible.';
        return NextResponse.json({error:`Another filing reservation won the compare-and-swap and is protected.${detail}`},{status:409,...noStore});
      }
      return NextResponse.json({error:'The item was cancelled or changed before filing could be reserved.'},{status:409,...noStore});
    }
  }
  if (createdRecordType) {
    note = 'Recovered the existing filing — no duplicate was created.';
  } else if (finalType === 'expense' || finalType === 'income') {
    if (!amount) return NextResponse.json({ error: 'Add the amount before confirming money.' }, { status: 400 });
    const { error } = await supabase.from('money_entries').upsert(
      {
        id: item.id,
        user_id: user.id,
        type: finalType,
        amount,
        date: item.event_date ? `${item.event_date}T12:00:00Z` : semantic?.capturedAt ?? new Date().toISOString(),
        source: 'dump',
        category: item.extracted?.category ?? null,
        note: item.course_code ? `${title} (${item.course_code})` : title,
      },
      { onConflict: 'id', ignoreDuplicates: true },
    );
    if (error) return NextResponse.json({ error: 'Money record was not created. Try again.' }, { status: 503, ...noStore });
    const {data:written} = await supabase.from('money_entries').select('type,amount,source')
      .eq('id',item.id).eq('user_id',user.id).maybeSingle();
    if (!written || written.source !== 'dump' || written.type !== finalType || Number(written.amount) !== amount)
      return NextResponse.json({error:'A concurrent filing used different details. No second record was created.'},{status:409,...noStore});
    createdRecordType = 'money_entry';
    createdRecordId = item.id;
  } else if (finalType === 'goal' && item.extracted?.category === 'savings') {
    // Savings conversion: "saved 5k" -> Wealth savings contribution of
    // ₦5,000 to a finance target. Amount preserved, repeated savings add
    // to the same target, and flow_kind 'saving' reduces available balance
    // so safe-to-spend is aware. Never an expense, never a spawned goal.
    if (!amount) return NextResponse.json({ error: 'Add the amount before confirming savings.' }, { status: 400 });
    const { data: existingEntry } = await supabase
      .from('money_entries').select('id, target_id').eq('id', item.id).eq('user_id', user.id).maybeSingle();
    if (existingEntry) {
      createdRecordType = 'savings_contribution';
      createdRecordId = item.id;
      note = 'Already filed — savings not double-counted.';
    } else {
      let { data: target } = await supabase
        .from('finance_targets').select('id').eq('user_id', user.id).eq('status', 'active')
        .order('created_at', { ascending: true }).limit(1).maybeSingle();
      if (!target) {
        const created = await supabase.from('finance_targets')
          .insert({ user_id: user.id, title: 'Savings', target_amount: amount, current_amount: 0, status: 'active', description: 'Default savings target created from a dump.' })
          .select('id').single();
        if (created.error || !created.data) return NextResponse.json({ error: 'Savings target was not created. Try again.' }, { status: 503, ...noStore });
        target = created.data;
      }
      const { error } = await supabase.from('money_entries').insert({
        id: item.id, user_id: user.id, type: 'saving', flow_kind: 'saving', amount,
        date: item.event_date ? `${item.event_date}T12:00:00Z` : semantic?.capturedAt ?? new Date().toISOString(),
        source: 'dump', category: 'Savings', note: title, target_id: target.id,
      });
      if (error) return NextResponse.json({ error: 'Savings record was not created. Try again.' }, { status: 503, ...noStore });
      const {data:written} = await supabase.from('money_entries').select('type,amount,source')
        .eq('id',item.id).eq('user_id',user.id).maybeSingle();
      if (!written || written.type !== 'saving' || written.source !== 'dump' || Number(written.amount) !== amount)
        return NextResponse.json({error:'A concurrent filing used different details. No second contribution was created.'},{status:409,...noStore});
      const { error: targetError } = await supabase.rpc('adjust_target', { target_uuid: target.id, amount_delta: amount });
      if (targetError) {
        await supabase.from('money_entries').delete().eq('id', item.id).eq('user_id', user.id);
        return NextResponse.json({ error: 'Could not update the savings target. Try again.' }, { status: 503, ...noStore });
      }
      createdRecordType = 'savings_contribution';
      createdRecordId = item.id;
      note = 'Filed as savings into your Wealth target.';
    }
  } else if (finalType === 'goal') {
    // Frequency preservation: goals.checkin_config supports daily and
    // weekly-on-a-named-day exactly ("I want to workout daily" -> Goal
    // "Workout" with a daily check-in). Other frequencies have no goal
    // column, so they are kept in the description + dump metadata instead
    // of being silently dropped or turned into an invented deadline.
    const frequency = item.extracted?.frequency ?? null;
    const weekday = Number.isInteger(item.extracted?.weekday) && item.extracted.weekday >= 0 && item.extracted.weekday <= 6
      ? item.extracted.weekday : null;
    const checkinConfig = frequency === 'daily'
      ? { frequency: 'daily', days: [], time: '20:00', channels: ['push'] }
      : frequency === 'weekly' && weekday != null
        ? { frequency: 'weekly', days: [weekday], time: '20:00', channels: ['push'] }
        : null;
    const { error } = await supabase.from('goals').upsert(
      {
        id: item.id,
        user_id: user.id,
        title,
        description: frequency && !checkinConfig ? `Repeats ${frequency} — from a dump.` : null,
        deadline: item.event_date ? `${item.event_date}T12:00:00Z` : null,
        category: item.extracted?.category ?? item.course_code ?? null,
        status: 'active',
        ...(checkinConfig ? { checkin_config: checkinConfig } : {}),
      },
      { onConflict: 'id', ignoreDuplicates: true },
    );
    if (error) return NextResponse.json({ error: 'Goal was not created. Try again.' }, { status: 503, ...noStore });
    createdRecordType = 'goal';
    createdRecordId = item.id;
    if (checkinConfig) note = `Filed as a ${checkinConfig.frequency} goal — check-in set to ${checkinConfig.frequency}.`;
    else if (frequency) note = `Filed as a goal — ${frequency} repeat kept on the goal.`;
  } else if (finalType === 'assignment' && item.date_certainty === 'confirmed' && item.event_date) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('scheduling_timezone,timezone')
      .eq('user_id', user.id)
      .maybeSingle();
    const timezone = profile?.scheduling_timezone || profile?.timezone || 'UTC';
    let deadline: string;
    try {
      deadline = resolveLocalDeadline(`${item.event_date}T12:00`, timezone);
    } catch {
      return NextResponse.json({ error: 'Choose a valid day in your scheduling timezone.' }, { status: 400, ...noStore });
    }
    const { error } = await supabase.rpc('assignment_mutate', {
      p_action: 'create',
      p_id: item.id,
      p_revision: null,
      p_fields: {
        title,
        description: null,
        deadline,
        priority: 'medium',
        category: item.course_code ?? null,
        reminder_config: { enabled: true, channels: ['push'], offsetMinutes: [1440, 120] },
        timezone,
      },
    });
    if (error) return NextResponse.json({ error: 'Assignment was not created. Try again.' }, { status: 503, ...noStore });
    createdRecordType = 'assignment';
    createdRecordId = item.id;
  } else if (separateTask) {
    const result = await supabase.rpc('file_dated_task', { p_item: id, p_review: {
      title, course_code: item.course_code, event_date: item.event_date, date_certainty: item.date_certainty,
      dateRole: item.extracted.dateRole, answered: parsed.data.correctedType === 'task',
    } }).single();
    if (result.error) return NextResponse.json({ error: 'Task confirmation failed. Refresh and check the reading.' }, { status: 409, ...noStore });
    filedTask = result.data as typeof item;
    createdRecordId = item.id;
    createdRecordType = 'task';
    note = item.date_certainty === 'tentative' ? 'Kept as tentative.' : (item.extracted.dateRole === 'deadline' ? 'Due ' : 'Scheduled for ') + item.event_date + '.';
  } else if (finalType === 'task') {
    // Frequency preservation: task_schedules supports daily (all seven
    // weekdays) and weekly on a named weekday. A weekly/monthly repeat
    // with no named day has no schedule column, so it is kept in the
    // description + dump metadata rather than inventing a day.
    const frequency = item.extracted?.frequency ?? null;
    const weekday = Number.isInteger(item.extracted?.weekday) && item.extracted.weekday >= 0 && item.extracted.weekday <= 6
      ? item.extracted.weekday : null;
    const scheduleDays = frequency === 'daily'
      ? [0, 1, 2, 3, 4, 5, 6]
      : frequency === 'weekly' && weekday != null ? [weekday] : null;
    const { error } = await supabase.from('recurring_tasks').upsert(
      {
        id: item.id, user_id: user.id, title,
        description: frequency && !scheduleDays ? `Repeats ${frequency} — from a dump.${item.event_date ? ' Stated date: ' + item.event_date + ' (not scheduled).' : ''}` : null,
        category: item.extracted?.category ?? item.course_code ?? null, active: true,
      },
      { onConflict: 'id', ignoreDuplicates: true },
    );
    if (error) return NextResponse.json({ error: 'Task was not created. Try again.' }, { status: 503, ...noStore });
    if (scheduleDays) {
      const { error: scheduleError } = await supabase.from('task_schedules').upsert(
        scheduleDays.map((day) => ({ task_id: item.id, weekday: day })),
        { onConflict: 'task_id,weekday', ignoreDuplicates: true },
      );
      if (scheduleError) return NextResponse.json({ error: 'Task created but its repeat schedule was not saved. Try again.' }, { status: 503, ...noStore });
      note = frequency === 'daily' ? 'Scheduled every day.' : 'Scheduled weekly on the day you named.';
    }
    if (item.event_date && item.date_certainty !== 'confirmed' && !note) note = 'Filed as a task without a firm scheduled day. Your tentative date stays in the dump history.';
    if (frequency && !scheduleDays && !note) note = `Filed as a task — ${frequency} repeat kept on the task.`;
    createdRecordType = 'task';
    createdRecordId = item.id;
  } else if (finalType === 'note') {
    // Notes get a proper searchable home (migration 0027), idempotent by id.
    const { error } = await supabase.from('notes').upsert(
      { id: item.id, user_id: user.id, title, body: item.raw_segment, course_code: item.course_code ?? null, source: 'dump' },
      { onConflict: 'id', ignoreDuplicates: true },
    );
    if (error) return NextResponse.json({ error: 'Notes storage is not set up yet (migration 0027).' }, { status: 503, ...noStore });
    createdRecordType = 'note';
    createdRecordId = item.id;
    note = 'Filed in Notes — searchable.';
  } else if (['bill', 'budget', 'expected', 'debt'].includes(finalType)) {
    // Wealth planning conversions (2026-12-13). Existing tables/RPCs only;
    // NGN only because bills/budgets are NGN-authoritative in Wealth.
    if (!amount) return NextResponse.json({ error: 'Add the amount before confirming this.' }, { status: 400 });
    if (item.currency && item.currency !== 'NGN') {
      return NextResponse.json(
        { error: 'Wealth bills, budgets, expected money and debts are in naira — convert the amount or file it manually in Wealth.' },
        { status: 400 },
      );
    }
    const extracted = item.extracted ?? {};
    const wealthCategory = extracted.wealthCategory ?? 'Other';
    const { data: profile } = await supabase
      .from('profiles').select('scheduling_timezone,timezone').eq('user_id', user.id).maybeSingle();
    const timezone = profile?.scheduling_timezone || profile?.timezone || 'UTC';
    const amountText = amount.toFixed(2);

    if (finalType === 'bill') {
      const { data: existing } = await supabase
        .from('wealth_recurring_bills').select('id').eq('id', item.id).eq('user_id', user.id).maybeSingle();
      if (existing) {
        createdRecordType = 'wealth_recurring_bill';
        createdRecordId = item.id;
        note = 'Already filed — bill not duplicated.';
      } else {
        const frequency = ['weekly', 'monthly', 'quarterly', 'yearly'].includes(extracted.frequency)
          ? extracted.frequency : 'monthly';
        const firstDue = item.event_date ?? new Date().toISOString().slice(0, 10);
        const { error } = await supabase.rpc('wealth_bill_mutate', {
          p_action: 'create', p_id: item.id, p_revision: 0, p_request: item.id, p_timezone: timezone,
          p_fields: {
            title: title.slice(0, 120), category: wealthCategory, merchant: null, amount: amountText,
            frequency, firstDue, endDate: null, reminderEnabled: false,
          },
        });
        if (error) return NextResponse.json({ error: 'Bill was not created. Check Wealth bills are set up, then try again.' }, { status: 503, ...noStore });
        createdRecordType = 'wealth_recurring_bill';
        createdRecordId = item.id;
        note = item.event_date
          ? `Filed as a ${frequency} bill — it now counts against safe-to-spend when due.`
          : 'Filed as a monthly bill starting today (no due date was stated) — adjust it in Wealth.';
      }
    } else if (finalType === 'budget') {
      // Budgets are per current month + category; setting the same limit
      // again is a replay, not a second budget.
      const month = `${new Date().toISOString().slice(0, 7)}-01`;
      const { data: existing } = await supabase
        .from('wealth_monthly_budgets').select('id,revision,limit_amount,active')
        .eq('user_id', user.id).eq('month', month).eq('category', wealthCategory).maybeSingle();
      if (existing?.active && Number(existing.limit_amount) === amount) {
        createdRecordType = 'wealth_monthly_budget';
        createdRecordId = existing.id;
        note = 'Already filed — that budget limit is set.';
      } else {
        const { data, error } = await supabase.rpc('wealth_budget_mutate', {
          p_action: 'set', p_month: month, p_category: wealthCategory, p_limit: amountText,
          p_revision: existing?.revision ?? 0, p_request_id: item.id, p_timezone: timezone,
        });
        if (error) return NextResponse.json({ error: 'Budget was not set. Check Wealth budgets are set up, then try again.' }, { status: 503, ...noStore });
        createdRecordType = 'wealth_monthly_budget';
        createdRecordId = data?.id ?? existing?.id ?? item.id;
        note = `${wealthCategory} budget set for this month.`;
      }
    } else if (finalType === 'expected') {
      const frequency = ['one_off', 'weekly', 'monthly', 'quarterly', 'yearly', 'irregular'].includes(extracted.frequency)
        ? extracted.frequency : 'one_off';
      const { error } = await supabase.from('wealth_expected_flows').upsert(
        {
          id: item.id, user_id: user.id, direction: extracted.direction ?? 'income', title: title.slice(0, 255),
          category: wealthCategory, amount_min: amount, amount_max: null, frequency,
          expected_on: item.event_date ? `${item.event_date}T12:00:00Z` : null,
          timing_hint: item.date_certainty === 'confirmed' ? null : 'Date tentative — from a dump.',
          note: 'From a dump.',
        },
        { onConflict: 'id', ignoreDuplicates: true },
      );
      if (error) return NextResponse.json({ error: 'Expected money was not created. Try again.' }, { status: 503, ...noStore });
      createdRecordType = 'wealth_expected_flow';
      createdRecordId = item.id;
      note = 'Filed as expected money — confirm it in Wealth when it lands.';
    } else {
      // Debt: create_wealth_debt also records the borrow/lend cash movement
      // atomically. It mints its own id, so idempotency is by dump marker.
      const counterparty = parsed.data.counterparty ?? extracted.counterparty ?? null;
      if (!counterparty) {
        return NextResponse.json({ error: 'Add who this debt is with before confirming.' }, { status: 400 });
      }
      const marker = `From dump ${item.id}`;
      const { data: existing } = await supabase
        .from('wealth_debts').select('id').eq('user_id', user.id).like('note', `${marker}%`).maybeSingle();
      if (existing) {
        createdRecordType = 'wealth_debt';
        createdRecordId = existing.id;
        note = 'Already filed — debt not duplicated.';
      } else {
        const kind = extracted.debtKind === 'receivable' ? 'receivable' : 'liability';
        const { data, error } = await supabase.rpc('create_wealth_debt', {
          p_kind: kind, p_counterparty: counterparty, p_amount: amount,
          p_due_date: item.event_date ? `${item.event_date}T12:00:00Z` : null,
          p_note: `${marker}: ${title}`,
        });
        if (error) return NextResponse.json({ error: 'Debt was not created. Try again.' }, { status: 503, ...noStore });
        createdRecordType = 'wealth_debt';
        createdRecordId = data?.id ?? item.id;
        note = kind === 'liability'
          ? `Filed as money you owe ${counterparty}.`
          : `Filed as money ${counterparty} owes you.`;
      }
    }
  } else {
    // Keep approximate dates as interpretation metadata, outside the calendar.
    createdRecordType = 'dump_item_watchlist';
    createdRecordId = item.id;
    note = 'No date announced yet — on your watchlist, no deadline invented.';
  }

  const correctedSnapshot = {
    type: finalType, title, amount, courseCode: item.course_code ?? null,
    eventDate: item.event_date ?? null, dateCertainty: item.date_certainty,
    category: item.extracted?.category ?? null, frequency: item.extracted?.frequency ?? null,
    weekday: item.extracted?.weekday ?? null,
    counterparty: parsed.data.counterparty ?? item.extracted?.counterparty ?? null,
    debtKind: item.extracted?.debtKind ?? null, direction: item.extracted?.direction ?? null,
    wealthCategory: item.extracted?.wealthCategory ?? null, venue: item.extracted?.venue ?? null,
  };
  const changedFields = Object.keys(correctedSnapshot).filter(
    (k) => JSON.stringify((proposedSnapshot as Record<string, unknown>)[k]) !== JSON.stringify((correctedSnapshot as Record<string, unknown>)[k]),
  );
  // An answered always-ask question is a training label even when he
  // picks the provisional type, so similar-fashion dumps settle next time.
  if (changedFields.length || item.extracted?.question) {
    // Append-only training record: original words, prediction, corrected
    // filing and exactly which fields changed. Feeds personal adaptation
    // immediately and retraining later. Private to this user (RLS).
    await supabase.from('dump_corrections').insert({
      dump_item_id: item.id,
      user_id: user.id,
      proposed_type: item.proposed_type,
      corrected_type: finalType,
      proposed: proposedSnapshot,
      corrected: { ...correctedSnapshot, changedFields },
    });
  }

  const { data: updated, error: updateError } = filedTask ? { data: filedTask, error: null } : await supabase
    .from('dump_items')
    .update({
      status: 'confirmed',
      final_type: finalType,
      title,
      amount,
      course_code: item.course_code,
      event_date: item.event_date,
      date_certainty: item.date_certainty,
      extracted: item.extracted,
      created_record_type: createdRecordType,
      created_record_id: createdRecordId,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('user_id', user.id)
    .select('*')
    .single();
  if (updateError) return NextResponse.json({ error: 'Record created but inbox update failed. Refresh.' }, { status: 503, ...noStore });

  // Automatic shadow scoring: the user's final filing is ground truth.
  // Both live and shadow proposals are scored, the running per-user score
  // updates. Promotion recommendations are never persisted. Shadow storage
  // problems never fail a confirm the user already completed.
  let modelDecision: { action: string; reason: string; live: string } | null = null;
  const shadow = item.extracted?.shadow;
  if (!recordingFirmDate && shadow?.proposal && shadow.liveVersion && shadow.shadowVersion) {
    try {
      const truth: DumpTruth = {
        type: finalType as DumpItemType,
        amount,
        courseCode: item.course_code ?? null,
        eventDate: item.event_date ?? null,
        counterparty: parsed.data.counterparty ?? item.extracted?.counterparty ?? null,
      };
      const liveScore = scoreProposal(
        {
          type: proposedSnapshot.type as DumpItemType, amount: proposedSnapshot.amount,
          courseCode: proposedSnapshot.courseCode, date: proposedSnapshot.eventDate,
          counterparty: proposedSnapshot.counterparty,
        },
        truth,
      );
      const shadowScore = scoreProposal(shadow.proposal, truth);
      const { error: scoreError } = await supabase.from('dump_shadow_scores').insert({
        dump_item_id: item.id,
        user_id: user.id,
        live_version: shadow.liveVersion,
        shadow_version: shadow.shadowVersion,
        live_proposal: proposedSnapshot,
        shadow_proposal: shadow.proposal,
        truth,
        live_type_correct: liveScore.typeCorrect,
        shadow_type_correct: shadowScore.typeCorrect,
        live_fully_correct: liveScore.fullyCorrect,
        shadow_fully_correct: shadowScore.fullyCorrect,
      });
      // Unique dump_item_id: a replayed confirm cannot double-score.
      if (!scoreError) {
        const { data: stateRow } = await supabase
          .from('dump_model_state').select('*').eq('user_id', user.id).maybeSingle();
        const state = stateFromRow(stateRow ?? null, user.id);
        if (state.status === 'shadowing'
          && state.liveVersion === shadow.liveVersion
          && state.shadowVersion === shadow.shadowVersion) {
          const result = applyScoredDump(state, { userId: user.id, live: liveScore, shadow: shadowScore });
          if (result.decision.action !== 'promote') await supabase.from('dump_model_state')
            .upsert(stateToRow(result.state), { onConflict: 'user_id' });
          if (result.decision.action === 'discard') {
            modelDecision = {
              action: result.decision.action,
              reason: result.decision.reason,
              live: result.state.liveVersion,
            };
          }
        }
      }
    } catch { /* shadow scoring never blocks the user's confirm */ }
  }
  // Felt adaptation: plain feedback the moment a correction lands. The
  // personal layer applies on the NEXT similar-fashion dump immediately —
  // it does not wait for shadow promotion of the base model.
  const TYPE_LABELS: Record<string, string> = {
    task: 'Task', assignment: 'Assignment', expense: 'Expense', income: 'Income',
    goal: 'Goal', note: 'Note', bill: 'Bill', budget: 'Budget',
    expected: 'Expected money', debt: 'Debt',
  };
  const learned = changedFields.includes('type') || item.extracted?.question
    ? `Learned — similar dumps will come back as ${TYPE_LABELS[finalType] ?? finalType}.`
    : changedFields.length
      ? `Learned — similar dumps will use your corrected ${changedFields.join(', ')}.`
      : null;
  const publicItem = updated?.extracted && 'shadow' in updated.extracted
    ? { ...updated, extracted: { ...updated.extracted, shadow: undefined } }
    : updated;
  return NextResponse.json({ item: publicItem, note, learned, modelDecision }, noStore);
}
