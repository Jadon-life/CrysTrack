'use client';
import * as Dialog from '@radix-ui/react-dialog';
import { moneyPresentation, type MoneyMode } from '@/lib/money-presentation';

export function MoneyAmount({
  amount,
  currency = 'NGN',
  rate,
  mode = 'everyday',
  inspect = true,
}: {
  amount: string | number;
  currency?: 'NGN' | 'USD';
  rate?: number | null;
  mode?: MoneyMode;
  inspect?: boolean;
}) {
  const view = moneyPresentation(amount, currency, rate, { mode });
  if (!view.approximate || !inspect)
    return (
      <span className="tabular-nums" title={view.detail} data-money-presentation>
        {view.text}
        {view.approximate && <span className="sr-only"> · {view.detail}</span>}
      </span>
    );
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button
          type="button"
          aria-label={`Inspect ${view.text}. ${view.detail}`}
          data-money-presentation
          title="Inspect amount"
          className="money-amount-trigger min-h-10 max-w-full rounded-md text-left tabular-nums"
        >
          {view.text}
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="money-details-overlay" />
        <Dialog.Content className="money-details-dialog">
          <Dialog.Title className="text-lg font-semibold">Amount details</Dialog.Title>
          <Dialog.Description className="mt-3 text-sm text-[var(--text)] tabular-nums">
            {view.detail}
          </Dialog.Description>
          <p className="mt-3 text-sm text-[var(--muted)]">
            Rounded and indicative displays are for reading only. Displayed approximations may not
            add up; recorded amounts and calculations stay unchanged.
          </p>
          <Dialog.Close className="mt-4 min-h-10 rounded-lg border border-white/25 px-4 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]">
            Close details
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
