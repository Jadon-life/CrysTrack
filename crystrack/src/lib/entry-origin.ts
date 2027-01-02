import {z} from 'zod';
import {sourceAmountToNgn} from './wealth-input-currency';

export const entryOrigin = z.object({
  currency:z.literal('USD'),
  amount:z.string().regex(/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/),
  rate:z.string().regex(/^(0|[1-9]\d{0,9})(\.\d{1,12})?$/),
}).strict();

export function matchesOrigin(origin:unknown, amount:unknown) {
  if (origin==null) return true; // NGN-native or an older NGN ledger payload
  const result=entryOrigin.safeParse(origin);
  if (!result.success) return false;
  const {amount:raw,rate}=result.data;
  const converted=sourceAmountToNgn(raw,'USD',Number(rate));
  return !!converted && converted.quote===rate && converted.ngn===sourceAmountToNgn(String(amount),'NGN',null)?.ngn;
}
