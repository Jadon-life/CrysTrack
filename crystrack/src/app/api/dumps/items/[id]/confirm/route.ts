import { interpret, filingError } from '@/lib/dump/decide';
import { modelWeights } from '@/lib/dump-shadow';
import { createClient } from '@/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { applyScoredDump, scoreProposal, stateFromRow, stateToRow, type DumpTruth } from '@/lib/dump-shadow';
import type { DumpItemType } from '@/lib/dump-sorter';

const noStore = { headers: { 'Cache-Control': 'private, no-store' } };
const schema = z.object({
  action: z.enum(['confirm', 'dismiss']),
  correctedType: z.enum(['task', 'assignment', 'expense', 'income', 'goal', 'note', 'bill', 'budget', 'expected', 'debt']).optional(),
  counterparty: z.string().trim().min(1).max(255).optional(),
  title: z.string().trim().min(1).max(255).optional(),
  amount: z.number().positive().max(100_000_000).nullable().optional(),
  courseCode: z.string().trim().min(1).max(20).optional(),
  eventDate: z.string().date().nullable().optional(),
  dateRole: z.enum(['deadline', 'scheduled']).optional(),
  dateCertainty: z.enum(['confirmed', 'tentative', 'unknown']).optional(),
  category: z.string().trim().min(1).max(80).optional(),
  frequency: z.enum(['one_off', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'irregular']).optional(),
  weekday: z.number().int().min(0).max(6).optional(),
  debtKind: z.enum(['liability', 'receivable']).optional(),
  debtMovement: z.enum(['existing', 'new']).optional(),
  direction: z.enum(['income', 'expense']).optional(),
  wealthCategory: z.string().trim().min(1).max(80).optional(),
  venue: z.string().trim().min(1).max(120).optional(),
}).strict();

type FiledResult = {
  item: Record<string, unknown>;
  note?: string | null;
  changedFields?: string[];
  recordingFirmDate?: boolean;
  replayed?: boolean;
};

function filingStatus(code?: string) {
  if (code === 'PT400' || code === '22023') return 400;
  if (code === 'PT404') return 404;
  if (code === 'PT409') return 409;
  if (code === '42501') return 403;
  return 503;
}

// All destination effects, the dump state transition and an idempotent receipt
// are committed by dump_item_file in one PostgreSQL transaction. The handler
// only validates the user's reading and performs non-critical shadow scoring.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: 'Invalid item.' }, { status: 400, ...noStore });
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, ...noStore });

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: 'Review the correction and try again.' }, { status: 400, ...noStore });
  const { data: item, error: itemError } = await supabase.from('dump_items').select('*')
    .eq('id', id).eq('user_id', user.id).maybeSingle();
  if (itemError) return NextResponse.json({ error: 'Dump brain storage is not set up yet.' }, { status: 503, ...noStore });
  if (!item) return NextResponse.json({ error: 'Item not found.' }, { status: 404, ...noStore });

  const recordingFirmDate = item.status === 'confirmed' && item.created_record_type === 'dump_item_watchlist'
    && item.final_type === 'assignment' && parsed.data.action === 'confirm'
    && parsed.data.dateCertainty === 'confirmed' && Boolean(parsed.data.eventDate)
    && (!parsed.data.correctedType || parsed.data.correctedType === 'assignment');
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
  }

  if (parsed.data.action === 'confirm') {
    if (item.extracted?.question && !parsed.data.correctedType && !recordingFirmDate) {
      return NextResponse.json({ error: item.extracted.question }, { status: 400, ...noStore });
    }
    const semantic = item.extracted?.semantic;
    if (semantic && !recordingFirmDate) {
      const { data: parent } = await supabase.from('dumps').select('raw_text')
        .eq('id', item.dump_id).eq('user_id', user.id).maybeSingle();
      const capture = new Date(semantic.capturedAt);
      if (!parent || !Number.isFinite(capture.getTime())) return NextResponse.json({ error: 'Cannot verify capture.' }, { status: 409, ...noStore });
      const original = interpret(parent.raw_text, capture, [], {
        timezone: semantic.timezone, model: modelWeights(semantic.model) ?? undefined,
      }).cards[item.position];
      if (!original || original.raw !== item.raw_segment || original.semantic.role !== semantic.role || original.currency !== item.currency ||
          (semantic.temporal?.clockTime && semantic.temporal.clockTime !== original.semantic.temporal.clockTime) ||
          (semantic.role === 'contribution' && (original.title !== item.title || (parsed.data.title && parsed.data.title !== original.title)))) {
        return NextResponse.json({ error: 'The original capture no longer matches this card.' }, { status: 409, ...noStore });
      }
      const reason = filingError(original, { ...parsed.data, correctedType: parsed.data.correctedType ?? item.proposed_type });
      if (reason) return NextResponse.json({ error: reason }, { status: 409, ...noStore });
    }

    const finalType = recordingFirmDate ? 'assignment' : parsed.data.correctedType ?? item.proposed_type;
    const amount = parsed.data.amount !== undefined ? parsed.data.amount : (item.amount != null ? Number(item.amount) : null);
    const moneyFiling = ['expense', 'income', 'bill', 'budget', 'expected', 'debt'].includes(finalType)
      || (finalType === 'goal' && ['savings','savings_target'].includes(item.extracted?.category));
    if (moneyFiling && item.currency && item.currency !== 'NGN') {
      return NextResponse.json({ error: 'This amount is in a foreign currency. Keep it waiting and use the Wealth currency-aware entry flow; it cannot be safely filed as naira.' }, { status: 400, ...noStore });
    }
    if (moneyFiling && (amount == null || !Number.isFinite(amount) || amount <= 0)) {
      return NextResponse.json({ error: 'Add a valid positive amount before confirming money.' }, { status: 400, ...noStore });
    }
  }

  const input = { ...parsed.data };
  const finalType = recordingFirmDate ? 'assignment' : parsed.data.correctedType ?? item.proposed_type;
  if (parsed.data.action === 'confirm' && finalType === 'task' && item.event_date) {
    input.dateRole = parsed.data.dateRole ?? item.extracted?.dateRole ?? 'scheduled';
  }
  const { data: filed, error: fileError } = await supabase.rpc('dump_item_file', { p_id: id, p_input: input });
  if (fileError || !filed?.item) {
    const message = fileError?.code === 'PT400' ? fileError.message
      : fileError?.code === 'PT409' ? 'This item changed or was already filed. Refresh and review its current destination.'
        : fileError?.code === 'PT404' ? 'Item not found.'
          : 'Could not complete this filing. Refresh and retry.';
    return NextResponse.json({ error: message },
      { status: filingStatus(fileError?.code), ...noStore });
  }
  const result = filed as FiledResult;
  const updated = result.item as {
    id: string; final_type: string | null; amount: number | string | null; course_code: string | null;
    event_date: string | null; extracted: Record<string, unknown> | null;
  };
  if (parsed.data.action === 'dismiss') {
    const publicItem = updated.extracted && 'shadow' in updated.extracted
      ? { ...updated, extracted: { ...updated.extracted, shadow: undefined } } : updated;
    return NextResponse.json({ item: publicItem, replayed: result.replayed ?? false }, noStore);
  }
  const finalTypeSaved = updated.final_type as DumpItemType;
  const amountSaved = updated.amount == null ? null : Number(updated.amount);
  const changedFields = Array.isArray(result.changedFields) ? result.changedFields : [];

  let modelDecision: { action: string; reason: string; live: string } | null = null;
  const shadow = item.extracted?.shadow;
  if (!result.recordingFirmDate && shadow?.proposal && shadow.liveVersion && shadow.shadowVersion) {
    try {
      const truth: DumpTruth = {
        type: finalTypeSaved, amount: amountSaved, courseCode: updated.course_code ?? null,
        eventDate: updated.event_date ?? null,
        counterparty: parsed.data.counterparty ?? (updated.extracted?.counterparty as string | null | undefined) ?? null,
      };
      const liveScore = scoreProposal({
        type: item.proposed_type as DumpItemType, amount: item.amount == null ? null : Number(item.amount),
        courseCode: item.course_code ?? null, date: item.event_date ?? null,
        counterparty: item.extracted?.counterparty ?? null,
      }, truth);
      const shadowScore = scoreProposal(shadow.proposal, truth);
      const { error: scoreError } = await supabase.from('dump_shadow_scores').insert({
        dump_item_id: item.id, user_id: user.id, live_version: shadow.liveVersion, shadow_version: shadow.shadowVersion,
        live_proposal: { type: item.proposed_type, amount: item.amount, courseCode: item.course_code, date: item.event_date, counterparty: item.extracted?.counterparty },
        shadow_proposal: shadow.proposal, truth,
        live_type_correct: liveScore.typeCorrect, shadow_type_correct: shadowScore.typeCorrect,
        live_fully_correct: liveScore.fullyCorrect, shadow_fully_correct: shadowScore.fullyCorrect,
      });
      if (!scoreError) {
        const { data: stateRow } = await supabase.from('dump_model_state').select('*').eq('user_id', user.id).maybeSingle();
        const state = stateFromRow(stateRow ?? null, user.id);
        if (state.status === 'shadowing' && state.liveVersion === shadow.liveVersion && state.shadowVersion === shadow.shadowVersion) {
          const scored = applyScoredDump(state, { userId: user.id, live: liveScore, shadow: shadowScore });
          if (scored.decision.action !== 'promote') await supabase.from('dump_model_state').upsert(stateToRow(scored.state), { onConflict: 'user_id' });
          if (scored.decision.action === 'discard') modelDecision = {
            action: scored.decision.action, reason: scored.decision.reason, live: scored.state.liveVersion,
          };
        }
      }
    } catch { /* shadow scoring cannot undo a committed user confirmation */ }
  }

  const labels: Record<string, string> = {
    task: 'Task', assignment: 'Assignment', expense: 'Expense', income: 'Income', goal: 'Goal', note: 'Note',
    bill: 'Bill', budget: 'Budget', expected: 'Expected money', debt: 'Debt',
  };
  const learned = changedFields.includes('type') || item.extracted?.question
    ? `Learned — similar dumps will come back as ${labels[finalTypeSaved] ?? finalTypeSaved}.`
    : changedFields.length ? `Learned — similar dumps will use your corrected ${changedFields.join(', ')}.` : null;
  const publicItem = updated.extracted && 'shadow' in updated.extracted
    ? { ...updated, extracted: { ...updated.extracted, shadow: undefined } } : updated;
  return NextResponse.json({ item: publicItem, note: result.note ?? null, learned, modelDecision, replayed: result.replayed ?? false }, noStore);
}
