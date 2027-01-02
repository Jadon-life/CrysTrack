'use client';

import React, { useState } from 'react';
import { ArcticDialog } from './arctic-dialog';
import { Button } from '@/components/ui/button';
import { CircleNotch as Loader2 } from '@phosphor-icons/react';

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

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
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
    <ArcticDialog title={title} busy={loading} onClose={() => { setError(''); onClose(); }}
      description={null}>
        {error && (
          <div role="alert" className="mb-4 p-3 rounded-lg bg-[#1E7EA0]/10 border border-[#1E7EA0]/20 text-[#4DB6D6] text-sm">
            {error}
          </div>
        )}
        <form onSubmit={handleSubmit}>
          <fieldset disabled={loading} className="min-w-0">{children}</fieldset>
          <div className="form-actions flex justify-end gap-3 mt-6">
            <Button type="button" variant="ghost" disabled={loading} onClick={() => { setError(''); onClose(); }}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={loading}>
              {loading && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              {title.startsWith('Create ')?title:'Save'}
            </Button>
          </div>
        </form>
    </ArcticDialog>
  );
}
