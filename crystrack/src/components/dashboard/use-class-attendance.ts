'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { fetcher, isQueued, post } from '@/lib/api';
import { pendingClassAttendance } from '@/lib/offline-first';
import { isRestrictedPreview } from '@/lib/preview/mode';

const record = z.object({
  timetable_id: z.string().uuid(), attended: z.boolean(), revision: z.number().int().nonnegative(),
});
const response = z.object({ records: z.array(record) });
type Attendance = z.infer<typeof record>;

export function useClassAttendance(owner: string | undefined, day: string) {
  const scope = JSON.stringify([owner, day]);
  const url = '/api/attendance?day=' + day;
  const generation = useRef(0);
  const activeScope = useRef(scope);
  const writing = useRef(false);
  const [snapshot, setSnapshot] = useState<{ scope: string; records: Attendance[]; pending: Record<string, boolean> } | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const preview = isRestrictedPreview();
  const invalidate = useCallback(() => { generation.current++; }, []);
  useLayoutEffect(() => { activeScope.current = scope; }, [scope]);

  const refresh = useCallback(async () => {
    if (!owner || activeScope.current !== scope) return;
    const id = ++generation.current;
    const [data, queued] = await Promise.all([
      fetcher(url).then(value => response.parse(value)).catch(() => null),
      pendingClassAttendance(day),
    ]);
    if (id !== generation.current || activeScope.current !== scope) return;
    const pending = Object.fromEntries(queued.flatMap(item =>
      typeof item.timetableId === 'string' && typeof item.attended === 'boolean' ? [[item.timetableId, item.attended]] : []));
    if (data) setSnapshot({ scope, records: data.records, pending });
    else setSnapshot(current => current?.scope === scope ? { ...current, pending } : null);
  }, [owner, day, scope, url]);

  useEffect(() => {
    const updated = () => { void refresh(); };
    let active = true;
    queueMicrotask(() => { if (active) updated(); });
    const failed = (event: Event) => {
      if (!(event instanceof CustomEvent) || event.detail?.kind !== 'class-attendance') return;
      setMessage('The saved attendance change could not be applied. Check the current mark and try again.');
      updated();
    };
    const timer = window.setInterval(updated, 60_000);
    window.addEventListener('focus', updated);
    window.addEventListener('crystrack-outbox-changed', updated);
    window.addEventListener('crystrack-offline-confirmed', updated);
    window.addEventListener('crystrack-outbox-dropped', failed);
    return () => {
      active = false;
      invalidate();
      window.clearInterval(timer);
      window.removeEventListener('focus', updated);
      window.removeEventListener('crystrack-outbox-changed', updated);
      window.removeEventListener('crystrack-offline-confirmed', updated);
      window.removeEventListener('crystrack-outbox-dropped', failed);
    };
  }, [invalidate, refresh]);

  const current = snapshot?.scope === scope ? snapshot : null;
  const find = (id: string) => current?.records.find(item => item.timetable_id === id);
  const attended = (id: string) => current?.pending[id] ?? find(id)?.attended ?? false;
  const pending = (id: string) => Object.hasOwn(current?.pending ?? {}, id);

  async function toggle(timetableId: string) {
    if (!current || writing.current || preview || pending(timetableId)) return;
    writing.current = true;
    setBusy(true);
    setMessage('');
    const revision = find(timetableId)?.revision ?? 0;
    const desired = !attended(timetableId);
    try {
      const data = await post('/api/attendance', {
        day, timetableId, attended: desired, revision, requestId: crypto.randomUUID(),
      });
      if (!isQueued(data)) {
        const next = record.parse(data);
        setSnapshot(state => state?.scope === scope ? {
          ...state, records: [...state.records.filter(item => item.timetable_id !== timetableId), next],
        } : state);
        window.dispatchEvent(new Event('crystrack-activity-updated'));
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Attendance could not be saved.');
    } finally {
      await refresh();
      writing.current = false;
      setBusy(false);
    }
  }

  return { attended, pending, toggle, disabled: !current || busy || preview, message };
}
