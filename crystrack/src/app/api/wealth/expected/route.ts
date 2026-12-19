import { expectedChange, expectedCreate, submitWealthCommitment } from '@/lib/wealth-commitment-api';

export function POST(request: Request) {
  return submitWealthCommitment(request, expectedCreate, ({ requestId, amountMin, ...input }) => ({
    id: requestId, operation: 'expected_create', input: { ...input, amount: amountMin },
  }), true);
}

export function PATCH(request: Request) {
  return submitWealthCommitment(request, expectedChange, body => ({
    id: body.requestId, operation: `expected_${body.action}`,
    input: { id: body.flowId, ...(body.action === 'confirm' ? { amount: body.actualAmount } : {}) },
  }));
}
