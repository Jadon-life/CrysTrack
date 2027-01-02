'use client';

import { useRef, useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from '@phosphor-icons/react';

interface ArcticDialogProps {
  title: string;
  description: ReactNode;
  onClose: () => void;
  busy?: boolean;
  closeLabel?: string;
  children: ReactNode;
}

// Mount only while open. The launchers live outside the portal, so keep
// their actual focus target even when a page has multiple launchers.
export function ArcticDialog({ title, description, onClose, busy, closeLabel, children }: ArcticDialogProps) {
  const opener = useRef<HTMLElement | null>(null);
  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="arctic-utility-overlay" />
        <Dialog.Content className="arctic-utility-dialog arctic-form-dialog" aria-busy={busy} {...(!description ? {'aria-describedby':undefined} : {})}
          onOpenAutoFocus={event => {
            opener.current = document.activeElement as HTMLElement;
            const input = Array.from((event.target as HTMLElement).querySelectorAll<HTMLElement>(
              'input:not([disabled]):not([type=hidden]):not([type=file]), textarea',
            )).find(field => field.getClientRects().length > 0);
            if (input) { event.preventDefault(); input.focus({ preventScroll: true }); }
          }}
          onCloseAutoFocus={event => {
            if (opener.current?.isConnected && !document.querySelector('[role="dialog"][data-state="open"]')) {
              event.preventDefault();
              opener.current.focus({ preventScroll: true });
            }
          }}
          onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
          onInteractOutside={event => { if (busy) event.preventDefault(); }}>
          <div className="form-heading flex items-center justify-between gap-3">
            <Dialog.Title className="text-xl font-semibold">{title}</Dialog.Title>
            <Dialog.Close disabled={busy} aria-label={closeLabel ?? `Close ${title}`} className="arctic-btn shrink-0">
              <X className="h-4 w-4" aria-hidden="true" />
            </Dialog.Close>
          </div>
          {description && <Dialog.Description className="sub mt-1 mb-5">{description}</Dialog.Description>}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ConfirmRemoval({ title, description, onClose, onRemove }: Pick<ArcticDialogProps, 'title' | 'description' | 'onClose'> & {
  onRemove: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function remove() {
    if (busy) return;
    setBusy(true);
    try { await onRemove(); onClose(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not confirm deletion.'); }
    finally { setBusy(false); }
  }
  return (
    <ArcticDialog title={title} description={description} onClose={onClose} busy={busy}>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" className="arctic-btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="arctic-btn text-rose-200" disabled={busy} onClick={() => void remove()}>
          {busy ? 'Deleting…' : 'Delete permanently'}
        </button>
      </div>
    </ArcticDialog>
  );
}
