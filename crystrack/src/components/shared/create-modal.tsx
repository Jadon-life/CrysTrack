'use client';

import React, { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { GlassCard } from './glass-card';
import { Button } from '@/components/ui/button';
import { X, Loader2 } from 'lucide-react';

interface CreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  onSubmit: (data: any) => Promise<void>;
  children: React.ReactNode;
}

export function CreateModal({ isOpen, onClose, title, onSubmit, children }: CreateModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const returnFocus = useRef<HTMLElement | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await onSubmit(e);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={open => { if (!open) onClose(); }}>
      <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/60" />
      <Dialog.Content aria-describedby={undefined}
        className="arctic-secondary fixed left-1/2 top-1/2 z-[101] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 outline-none"
        onOpenAutoFocus={() => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
        onCloseAutoFocus={event => { if (returnFocus.current?.isConnected) { event.preventDefault(); returnFocus.current.focus(); } }}>
      <GlassCard padding="lg" className="relative w-full max-h-[90dvh] overflow-y-auto">
        <div className="flex items-center justify-between mb-6">
          <Dialog.Title className="text-lg font-semibold text-white">{title}</Dialog.Title>
          <Dialog.Close asChild><button type="button" aria-label={`Close ${title}`} className="p-1 rounded-lg hover:bg-white/10 text-[#4DB6D6] hover:text-white transition-colors">
            <X className="w-5 h-5" />
          </button></Dialog.Close>
        </div>
        {error && (
          <div className="mb-4 p-3 rounded-lg bg-[#1E7EA0]/10 border border-[#1E7EA0]/20 text-[#4DB6D6] text-sm">
            {error}
          </div>
        )}
        <form onSubmit={handleSubmit}>
          {children}
          <div className="flex justify-end gap-3 mt-6">
            <Dialog.Close asChild><Button type="button" variant="ghost">Cancel</Button></Dialog.Close>
            <Button type="submit" variant="primary" disabled={loading}>
              {loading && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Save
            </Button>
          </div>
        </form>
      </GlassCard>
      </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
