import { NextResponse } from 'next/server';
import { z } from 'zod';
import type { createClient } from './supabase/server';

// Old clients lack keys. Never infer identity from equal amounts or names.
export async function submitCommitment(client: Awaited<ReturnType<typeof createClient>>,
  requestId: unknown, action: 'declare'|'borrow_lend'|'repay'|'plan'|'confirm', fields: Record<string, unknown>) {
  const key = z.string().uuid().safeParse(requestId === undefined ? crypto.randomUUID() : requestId);
  if (!key.success) return NextResponse.json({ error: 'Invalid submission ID.' }, { status: 400 });
  const {data,error} = await client.rpc('submit_wealth_commitment', {
    p_request: key.data, p_action: action, p_fields: fields,
  });
  if (error) {
    const conflict = ['PT409','P0001','23505'].includes(error.code);
    const invalid = ['PT400','23514','22003','22P02','22007','22008'].includes(error.code);
    return NextResponse.json({error: conflict ? 'This submission or balance changed. Refresh Wealth before continuing.'
      : invalid ? 'Check the details and enter a positive amount with at most two decimal places.'
      : 'Could not verify this submission. Retry with the same details.'}, {status:conflict ? 409 : invalid ? 400 : 503});
  }
  return NextResponse.json(data,{status:action==='confirm'||action==='repay' ? 200 : 201});
}
