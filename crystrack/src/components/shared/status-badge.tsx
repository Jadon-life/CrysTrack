'use client';

import React from 'react';
import { cn } from '@/lib/utils';

interface StatusBadgeProps {
  status: string;
  className?: string;
}

const statusStyles: Record<string, string> = {
  pending: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  completed: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  missed: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  not_scheduled: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  upcoming: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  due_soon: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  due_today: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  overdue: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  active: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  low: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  medium: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  high: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
  urgent: 'bg-[#1E7EA0]/10 text-[#4DB6D6] border-[#1E7EA0]/20',
};

export function StatusBadge({ status, className }: StatusBadgeProps) {
  return (
    <span 
      className={cn(
        'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border capitalize',
        statusStyles[status.toLowerCase()] || statusStyles.pending,
        className
      )}
    >
      {status.replace('_', ' ')}
    </span>
  );
}
