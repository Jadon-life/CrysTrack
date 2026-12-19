import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { sourceMoneySchema } from './wealth-source-money';

const amount = z.union([z.string(), z.number()]).transform(String)
  .pipe(z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/)).refine(value => /[1-9]/.test(value));
const day = z.string().date().nullish();
const note = z.string().max(10000).nullish();
const requestId = z.string().uuid();
const sourceMoney = sourceMoneySchema.nullish();
export const debtCreate = z.object({
  requestId, kind: z.enum(['receivable', 'liability']), movement: z.enum(['existing', 'new']),
  counterparty: z.string().trim().min(1).max(255), amount, dueDate: day, note, sourceMoney,
}).strict();
export const debtRepay = z.object({ requestId, debtId: z.string().uuid(), amount, sourceMoney }).strict();
export const expectedCreate = z.object({
  requestId, direction: z.enum(['income', 'expense']), title: z.string().trim().min(1).max(255),
  category: z.string().max(100).nullish(), amountMin: amount, amountMax: amount.nullish(),
  frequency: z.enum(['one_off', 'weekly', 'monthly', 'quarterly', 'yearly', 'irregular']),
  expectedOn: day, timingHint: z.string().max(255).nullish(), note, sourceMoney,
}).strict();
export const expectedChange = z.discriminatedUnion('action', [
  z.object({ requestId, flowId: z.string().uuid(), action: z.literal('confirm'), actualAmount: amount, sourceMoney }).strict(),
  z.object({ requestId, flowId: z.string().uuid(), action: z.literal('pause') }).strict(),
  z.object({ requestId, flowId: z.string().uuid(), action: z.literal('resume') }).strict(),
]);

export async function submitWealthCommitment<T>(
  request: Request, schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  submission: (body: T) => { id: string; operation: string; input: Record<string, unknown> },
  create = false,
) {
  const options = { headers: { 'Cache-Control': 'private, no-store' } };
  const fail = (error: string, status: number) => NextResponse.json({ error }, { ...options, status });
  const client = await createClient();
  const { data: { user }, error: authError } = await client.auth.getUser();
  if (authError || !user) return fail('Unauthorized', 401);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail('Review the amount, request ID, and commitment details.', 400);
  const { id, operation, input } = submission(parsed.data);
  const authored = parsed.data as { sourceMoney?: unknown };
  // The source envelope is separate from the strict accounting RPC payload.
  delete input.sourceMoney;
  const { data, error } = 'sourceMoney' in authored ? await client.rpc('wealth_currency_submit', {
    p_request_id: id, p_operation: operation, p_input: input, p_source_money: authored.sourceMoney ?? null,
  }) : await client.rpc('wealth_commitment_submit', {
    p_request_id: id, p_operation: operation, p_input: input,
  });
  if (error?.code === 'PT404') return fail('Commitment not found.', 404);
  if (error?.code === 'PT409' || error?.code === '23505') return fail('This request changed or the commitment was already completed.', 409);
  if (error?.code === 'PT422') return fail('Repayment exceeds the recorded balance.', 422);
  if (error && ['22023', '22003', '22007', '22008', '22P02'].includes(error.code)) return fail('Review the commitment details and try again.', 400);
  if (error || !data?.record) return fail('Could not verify the write. Retry the same submission.', 503);
  return NextResponse.json(data.record, { ...options, status: create && !data.replayed ? 201 : 200 });
}
