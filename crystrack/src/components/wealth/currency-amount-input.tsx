'use client';

import React from 'react';
import { exactMoney } from '@/lib/budget-money';
import { confirmSourceMoney, sourceMatchesInput, type SourceMoney, type MoneyQuote } from '@/lib/wealth-source-money';
import type { InputMoneyCurrency } from '@/lib/wealth-input-currency';
import { AmountShortcuts } from './amount-shortcuts';

export function CurrencyAmountInput({ id, label = 'Amount', value, currency, onChange, onCurrencyChange,
  sourceMoney, onSourceChange, quote, maximum = '', required = true, disabled = false,
}: {
  id: string; label?: string; value: string; currency: InputMoneyCurrency;
  onChange: (value: string) => void; onCurrencyChange: (currency: InputMoneyCurrency) => void;
  sourceMoney: SourceMoney | null; onSourceChange: (source: SourceMoney | null) => void;
  quote: MoneyQuote; maximum?: string; required?: boolean; disabled?: boolean;
}) {
  const confirmed = currency === 'USD' && sourceMatchesInput(sourceMoney, value, maximum);
  const preview = confirmed ? sourceMoney : confirmSourceMoney(value, quote, maximum);
  const change = (next: string) => { onSourceChange(null); onChange(next); };
  return <div className="min-w-0">
    <label htmlFor={id} className="mb-1.5 block text-xs font-semibold text-white/85">{label} ({currency}){required ? ' *' : ''}</label>
    <div className="flex min-w-0 gap-2">
      <select aria-label={`${label} currency`} value={currency} disabled={disabled}
        onChange={event => { onSourceChange(null); onCurrencyChange(event.target.value as InputMoneyCurrency); onChange(''); }}
        className="min-h-11 shrink-0 rounded-lg border border-white/15 bg-[#0B2A3D] px-2 text-sm text-white">
        <option value="NGN">₦ NGN</option><option value="USD">$ USD</option>
      </select>
      <input id={id} type="text" inputMode="decimal" value={value} onChange={event => change(event.target.value)}
        aria-label={`${label} (${currency})`} aria-describedby={`${id}-hint`} disabled={disabled} required={required} placeholder={currency === 'USD' ? '0.00' : '0'}
        className="min-h-11 min-w-0 flex-1 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-sm text-white" />
    </div>
    <AmountShortcuts currency={currency} onSelect={change} disabled={disabled} />
    {currency === 'USD' ? <div id={`${id}-hint`} className="mt-2 text-xs leading-relaxed text-white/65">
      {preview ? <label className="flex cursor-pointer items-start gap-2">
        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-[#4d8993]" checked={confirmed} disabled={disabled}
          onChange={event => onSourceChange(event.target.checked ? confirmSourceMoney(value, quote, maximum) : null)} />
        <span>Record {exactMoney(preview.ngn)}{preview.ngnMax ? `–${exactMoney(preview.ngnMax)}` : ''} at $1 = ₦{preview.rate}. Keep the original dollar amount.</span>
      </label> : <span>Enter an exact amount. A current reference rate is required to confirm its NGN book value.</span>}
    </div> : <p id={`${id}-hint`} className="mt-2 text-xs text-white/55">Recorded exactly in NGN. Up to two decimal places.</p>}
  </div>;
}
