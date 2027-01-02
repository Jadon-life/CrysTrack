'use client';
import { MomentField } from '@/components/shared/moment-field';
import React, { useRef, useState } from 'react';
import { ArcticDialog } from '@/components/shared/arctic-dialog';
import { CircleNotch as Loader2 } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { patch, post } from '@/lib/api';
import { AssignmentRow, localInput, resolveLocalDeadline, reminderLabel } from '@/lib/assignments';

const fieldClass =
  '[color-scheme:dark] min-h-10 w-full rounded-lg border border-white/20 bg-[#0B2A3D]/40 px-3 py-2 text-sm text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#A9E4F7]';
export function AssignmentEditor({
  assignment,
  timezone,
  onClose,
  onSaved,
  defaultChannels = [],
}: {
  assignment: AssignmentRow | null;
  timezone: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
  defaultChannels?: string[];
}) {
  const [title, setTitle] = useState(assignment?.title || '');
  const [description, setDescription] = useState(assignment?.description || '');
  const [deadline, setDeadline] = useState(assignment ? localInput(assignment.deadline, timezone) : '');
  const [priority, setPriority] = useState(assignment?.priority || 'medium');
  const [category, setCategory] = useState(assignment?.category || '');
  const [enabled, setEnabled] = useState(assignment?.reminder_config?.enabled ?? false);
  const [channels, setChannels] = useState<string[]>(
    assignment?.reminder_config?.channels || defaultChannels,
  );
  const [offsets, setOffsets] = useState<number[]>(
    assignment?.reminder_config?.offsetMinutes || [1440, 120, 0],
  );
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const intent = useRef<string | null>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (!title.trim()) throw new Error('Give this assignment a title.');
      if (enabled && !offsets.length) throw new Error('Choose a reminder time.');
      if (enabled && !channels.length) throw new Error('Choose at least one reminder channel.');
      const unchanged = assignment && deadline === localInput(assignment.deadline, timezone);
      if (!unchanged) resolveLocalDeadline(deadline, timezone);
      const body = {
        title,
        description,
        priority,
        category,
        ...(unchanged ? { deadline: assignment.deadline } : { localDeadline: deadline, timezone }),
        // The existing schema requires one channel even for an inactive reminder.
        reminderConfig: { enabled, channels: channels.length ? channels : ['push'], offsetMinutes: offsets },
      };
      if (assignment)
        await patch(`/api/assignments/${assignment.id}`, { ...body, revision: assignment.revision });
      else {
        intent.current ||= crypto.randomUUID();
        await post('/api/assignments', { ...body, id: intent.current });
      }
      await onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'We could not confirm the save. Refresh before retrying.');
    } finally {
      setBusy(false);
    }
  };
  const choices = [...new Set([10080, 2880, 1440, 360, 120, 60, 0, ...offsets])].sort((a, b) => b - a);
  return (
    <ArcticDialog title={assignment ? 'Edit assignment' : 'Create assignment'}
      onClose={onClose} busy={busy} description={`Deadlines use your saved timezone (${timezone}).`}>
            {error && (
              <p
                role="alert"
                className="mt-4 rounded-lg border border-[#A9E4F7]/30 bg-black/30 p-3 text-sm text-[#E6F8FF]"
              >
                {error}
              </p>
            )}
            <form onSubmit={submit} className="mt-5 space-y-4">
              <fieldset disabled={busy} className="space-y-4">
                <div>
                  <label htmlFor="assignment-title" className="mb-1 block text-sm text-[#A9E4F7]">
                    Title *
                  </label>
                  <input
                    id="assignment-title"
                    required
                    maxLength={255}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className={fieldClass}
                  />
                </div>
                <div>
                    <label htmlFor="assignment-category" className="mb-1 block text-sm text-[#A9E4F7]">
                      Course or subject
                    </label>
                    <input
                      id="assignment-category" placeholder="PHY 101"
                      maxLength={100}
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      className={fieldClass}
                    />
                  </div>
                <div>
                  <label htmlFor="assignment-deadline" className="mb-1 block text-sm text-[#A9E4F7]">
                    Deadline ({timezone}) *
                  </label>
                  <MomentField
                    id="assignment-deadline"
                    required
                    type="datetime-local"
                    value={deadline}
                    onChange={(e) => setDeadline(e.target.value)}
                    className={fieldClass}
                  />
                </div>
                <details className="arctic-advanced">
                  <summary>More options</summary>
                  <div>
                    <label htmlFor="assignment-priority" className="mb-1 block text-sm text-[#A9E4F7]">
                      Priority
                    </label>
                    <select
                      id="assignment-priority"
                      value={priority}
                      onChange={(e) => setPriority(e.target.value as typeof priority)}
                      className={fieldClass}
                    >
                      {['low', 'medium', 'high', 'urgent'].map((p) => (
                        <option key={p} value={p} className="bg-[#0B2A3D]">
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                  <label htmlFor="assignment-description" className="mb-1 block text-sm text-[#A9E4F7]">
                    Description
                  </label>
                  <textarea
                    id="assignment-description"
                    maxLength={10000}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className={fieldClass}
                  />
                </div>
                  <div className="space-y-3 rounded-xl border border-white/15 bg-black/20 p-3">
                  <label className="flex min-h-10 items-center gap-3 text-sm text-white">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setEnabled(e.target.checked)}
                      className="h-5 w-5 accent-[#4DB6D6]"
                    />{' '}
                    Assignment reminders
                  </label>
                  {enabled && <>
                  <p className="text-xs text-[#A9E4F7]">
                    Choose a channel and reminder times. Delivery follows your quiet hours and connected channels in Settings.
                  </p>
                  <fieldset className="flex flex-wrap gap-4">
                    <legend className="mb-1 text-sm text-[#A9E4F7]">Channels</legend>
                    {['push', 'telegram'].map((c) => (
                      <label key={c} className="flex min-h-10 items-center gap-2 text-sm text-white">
                        <input
                          type="checkbox"
                          checked={channels.includes(c)}
                          onChange={() =>
                            setChannels((old) => (old.includes(c) ? old.filter((x) => x !== c) : [...old, c]))
                          }
                        />
                        {c === 'push' ? 'Web Push' : 'Telegram'}
                      </label>
                    ))}
                  </fieldset>
                  <fieldset className="grid grid-cols-2 gap-2">
                    <legend className="mb-2 text-sm text-[#A9E4F7]">Remind me before the deadline</legend>
                    {choices.map((offset) => (
                      <label
                        key={offset}
                        className="flex min-h-10 items-center gap-2 rounded-lg border border-white/10 p-2 text-xs text-white"
                      >
                        <input
                          type="checkbox"
                          disabled={!offsets.includes(offset) && offsets.length >= 12}
                          checked={offsets.includes(offset)}
                          onChange={() =>
                            setOffsets((old) =>
                              old.includes(offset)
                                ? old.filter((x) => x !== offset)
                                : [...old, offset].sort((a, b) => b - a),
                            )
                          }
                        />
                        {reminderLabel(offset)}
                      </label>
                    ))}
                  </fieldset>
                  <details className="arctic-advanced"><summary>Custom timing</summary>
                  <label htmlFor="assignment-custom-offset" className="block text-xs text-[#A9E4F7]">
                    Custom offset in minutes (0–43200, up to 12 selected)
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="assignment-custom-offset"
                      type="number"
                      min={0}
                      max={43200}
                      step={1}
                      value={custom}
                      onChange={(e) => setCustom(e.target.value)}
                      className={fieldClass}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={!/^\d+$/.test(custom) || Number(custom) > 43200 || offsets.length >= 12}
                      onClick={() => {
                        setOffsets((old) => [...new Set([...old, Number(custom)])].sort((a, b) => b - a));
                        setCustom('');
                      }}
                    >
                      Add
                    </Button>
                  </div>
                  </details>
                  </>}
                </div>
                </details>
              </fieldset>
              <div className="form-actions flex justify-end gap-3">
                <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={busy}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
                </Button>
              </div>
            </form>
    </ArcticDialog>
  );
}
