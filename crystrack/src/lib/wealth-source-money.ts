import { z } from 'zod';
import { decimal, exactMoney, kobo } from './budget-money';
import { sourceAmountToNgn, type InputMoneyCurrency } from './wealth-input-currency';

const exactPositive = z.string().regex(/^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$/)
  .refine(value => { try { return kobo(value) > BigInt(0) && kobo(value) < BigInt(1000000000000); } catch { return false; } });
/** Original denomination and the conversion the owner actually confirmed.
 * These are book values, never a claim that a bank exchanged the money. */
export const sourceMoneySchema = z.object({
  currency: z.literal('USD'),
  amount: exactPositive,
  ngn: exactPositive,
  rate: z.string().regex(/^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$/).max(32)
    .refine(value => Number(value) >= 0.000001 && Number(value) < 10000000000),
  quotedAt: z.string().datetime({ offset: true }),
  confirmedAt: z.string().datetime({ offset: true }),
  amountMax: exactPositive.nullable().optional(),
  ngnMax: exactPositive.nullable().optional(),
}).strict().superRefine((source, context) => {
  const converted = sourceAmountToNgn(source.amount, 'USD', Number(source.rate));
  const upper = source.amountMax ? sourceAmountToNgn(source.amountMax, 'USD', Number(source.rate)) : null;
  if (!converted || converted.quote !== source.rate || converted.ngn !== source.ngn ||
      (source.amountMax ? !upper || upper.ngn !== source.ngnMax || kobo(source.amountMax) < kobo(source.amount) : Boolean(source.ngnMax))) {
    context.addIssue({ code: 'custom', message: 'The original amount and confirmed conversion must agree.' });
  }
});
export type SourceMoney = z.infer<typeof sourceMoneySchema>;
export type MoneyQuote = { usdNgn: number; stale?: boolean; updatedAt?: string | null } | null;

export function confirmSourceMoney(raw: string, quote: MoneyQuote, rawMax = '', now = new Date()): SourceMoney | null {
  const converted = sourceAmountToNgn(raw, 'USD', quote?.usdNgn, quote?.stale);
  const upper = rawMax ? sourceAmountToNgn(rawMax, 'USD', quote?.usdNgn, quote?.stale) : null;
  if (!converted || (rawMax && !upper)) return null;
  const parsed = sourceMoneySchema.safeParse({
    currency: 'USD', amount: decimal(kobo(raw)), ngn: converted.ngn, rate: converted.quote,
    quotedAt: quote?.updatedAt || now.toISOString(), confirmedAt: now.toISOString(),
    ...(rawMax ? { amountMax: decimal(kobo(rawMax)), ngnMax: upper!.ngn } : {}),
  });
  return parsed.success ? parsed.data : null;
}

export function sourceMatchesInput(source: SourceMoney | null | undefined, raw: string, rawMax = ''): source is SourceMoney {
  if (!sourceMoneySchema.safeParse(source).success) return false;
  try {
    return kobo(source!.amount) === kobo(raw) &&
      (rawMax ? Boolean(source!.amountMax) && kobo(source!.amountMax!) === kobo(rawMax) : !source!.amountMax);
  } catch { return false; }
}

export function authoredMoney(raw: string, currency: InputMoneyCurrency, source: SourceMoney | null, rawMax = '') {
  if (currency === 'USD') {
    if (!sourceMatchesInput(source, raw, rawMax)) throw new Error('Review and confirm the dollar conversion before saving.');
    return { amount: source.ngn, amountMax: source.ngnMax ?? null, sourceMoney: source };
  }
  const converted = sourceAmountToNgn(raw, 'NGN', null);
  const upper = rawMax ? sourceAmountToNgn(rawMax, 'NGN', null) : null;
  if (!converted || (rawMax && !upper) || (upper && kobo(upper.ngn) < kobo(converted.ngn)))
    throw new Error('Enter a positive amount with at most two decimal places.');
  return { amount: converted.ngn, amountMax: upper?.ngn ?? null, sourceMoney: null };
}

export function sourceMoneyLabel(raw: unknown): string | null {
  const parsed = sourceMoneySchema.safeParse(raw);
  if (!parsed.success) return null;
  return `${exactMoney(parsed.data.amount, 'USD')}${parsed.data.amountMax ? `–${exactMoney(parsed.data.amountMax, 'USD')}` : ''} entered · ${exactMoney(parsed.data.ngn, 'NGN')}${parsed.data.ngnMax ? `–${exactMoney(parsed.data.ngnMax, 'NGN')}` : ''} recorded`;
}

export const quickAmounts: Record<InputMoneyCurrency, readonly string[]> = {
  NGN: ['500', '1000', '2000', '5000'],
  USD: ['5', '10', '20', '50'],
};
