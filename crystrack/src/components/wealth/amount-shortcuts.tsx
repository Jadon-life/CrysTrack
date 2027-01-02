'use client';

import React from 'react';
import type { InputMoneyCurrency } from '@/lib/wealth-input-currency';

const quickAmounts: Record<InputMoneyCurrency, readonly string[]> = {
  NGN: ['500', '1000', '2000', '5000'],
  USD: ['5', '10', '20', '50'],
};

export function AmountShortcuts({ currency, onSelect, value, target, disabled = false }: {
  currency: InputMoneyCurrency; value?: string; target?: boolean; onSelect: (amount: string) => void; disabled?: boolean;
}) {
  return <div className="mt-2 grid min-w-0 grid-cols-4 gap-1.5" role="group" aria-label="Quick amounts">
    {(target&&currency==='NGN'?['5000','10000','20000','50000']:quickAmounts[currency]).map(amount => <button key={amount} aria-pressed={value===amount} type="button" disabled={disabled}
      onClick={() => onSelect(amount)} aria-label={`Set amount to ${currency} ${amount}`}
      className="min-h-11 min-w-0 rounded-lg border border-white/10 bg-white/[0.035] px-1 text-xs tabular-nums text-white/75 transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7] disabled:opacity-40">
      {currency === 'NGN' ? '₦' : '$'}{Number(amount).toLocaleString('en-NG')}
    </button>)}
  </div>;
}
