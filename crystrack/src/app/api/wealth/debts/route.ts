import { debtCreate, debtRepay, submitWealthCommitment } from '@/lib/wealth-commitment-api';

export function POST(request: Request) {
  return submitWealthCommitment(request, debtCreate, ({ requestId, ...input }) => ({
    id: requestId, operation: 'debt_create', input,
  }), true);
}

export function PATCH(request: Request) {
  return submitWealthCommitment(request, debtRepay, ({ requestId, debtId, amount }) => ({
    id: requestId, operation: 'debt_repay', input: { id: debtId, amount },
  }));
}
