import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  applyScoredDump, scoreProposal, stateFromRow, stateToRow, type DumpTruth,
} from '@/lib/dump-shadow';
import type { DumpItemType } from '@/lib/dump-sorter';

// Filing and correction records commit with the receipt inside PostgreSQL.
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };

function withoutShadow<T extends { extracted?: Record<string, unknown> | null }>(item: T): T {
  if (!item.extracted || !('shadow' in item.extracted)) return item;
  const extracted = { ...item.extracted };
  delete extracted.shadow;
  return { ...item, extracted };
}

const schema = z
  .object({
    action: z.enum(['confirm', 'dismiss']).default('confirm'),
    correctedType: z.enum(['task', 'assignment', 'expense', 'income', 'goal', 'note', 'bill', 'budget', 'expected', 'debt']).optional(),
    counterparty: z.string().trim().min(1).max(255).optional(),
    title: z.string().trim().min(1).max(255).optional(),
    amount: z.number().positive().max(100_000_000).nullable().optional(),
    courseCode: z.string().trim().min(1).max(20).optional(),
    eventDate: z.string().date().nullable().optional(),
    dateCertainty: z.enum(['confirmed', 'tentative', 'unknown']).optional(),
    category: z.string().trim().min(1).max(80).optional(),
    frequency: z.enum(['one_off', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'irregular']).optional(),
    weekday: z.number().int().min(0).max(6).optional(),
    debtKind: z.enum(['liability', 'receivable']).optional(),
    debtMovement: z.enum(['existing', 'new']).optional(),
    direction: z.enum(['income', 'expense']).optional(),
    budgetMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
    wealthCategory: z.string().trim().min(1).max(80).optional(),
    venue: z.string().trim().min(1).max(120).optional(),
    reviewVersion: z.string().uuid().optional(),
  })
  .strict();

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid item.' }, { status: 400 });
  }
  const supabase = await createClient();
  const {
    data: { user }, error: authError,
  } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid confirmation request.' }, { status: 400, ...noStore });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Review the correction and try again.' }, { status: 400 });

  const { data, error } = await supabase.rpc('dump_item_file', { p_id: id, p_input: parsed.data });
  if (error) {
    if (error.code === 'PT404') return NextResponse.json({ error: 'Item not found.' }, { status: 404, ...noStore });
    if (error.code === 'PT409' || error.code === '23505') return NextResponse.json({ error: 'This item changed or was already filed. Refresh and review it before retrying.' }, { status: 409, ...noStore });
    if (error.code === 'PT400' || error.code === '22023') return NextResponse.json({ error: error.message }, { status: 400, ...noStore });
    if (['22001', '22003', '22007', '22008', '22P02', '23514'].includes(error.code)) return NextResponse.json({ error: 'Check the filing details and try again.' }, { status: 400, ...noStore });
    return NextResponse.json({ error: 'The filing could not be verified. Retry the same submission.' }, { status: 503, ...noStore });
  }
  if (!data?.item) return NextResponse.json({ error: 'The filing response was incomplete.' }, { status: 503, ...noStore });
  const item = data.item;
  if (data.replayed || parsed.data.action === 'dismiss') {
    return NextResponse.json({ item: withoutShadow(item), replayed: Boolean(data.replayed), note: data.note ?? null }, noStore);
  }
  const { proposedSnapshot, changedFields, recordingFirmDate, note } = data;
  const finalType = item.final_type;
  const amount = item.amount == null ? null : Number(item.amount);

  // Automatic shadow scoring: the user's final filing is ground truth.
  // Both live and shadow proposals are scored, the running per-user score
  // updates, and clearly underperforming candidates can be discarded.
  // Promotion requires an independently validated version. Shadow storage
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
      const trustedWriter = createAdminClient();
      const { error: scoreError } = await trustedWriter.from('dump_shadow_scores').insert({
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
        const state = stateFromRow(stateRow?.verified_scores ? stateRow : null, user.id);
        if (state.status === 'shadowing'
          && state.liveVersion === shadow.liveVersion
          && state.shadowVersion === shadow.shadowVersion) {
          const result = applyScoredDump(state, { userId: user.id, live: liveScore, shadow: shadowScore });
          await trustedWriter.from('dump_model_state')
            .upsert({ ...stateToRow(result.state), verified_scores: true }, { onConflict: 'user_id' });
          if (result.decision.action !== 'continue') {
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
  const publicItem = withoutShadow(item);
  return NextResponse.json({ item: publicItem, note, learned, modelDecision }, noStore);
}
