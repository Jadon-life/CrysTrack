// WhatsApp Android-listener sync: shared contract + pure helpers.
//
// The listener app (android-listener/ in this repo) captures notifications
// from SELECTED groups only — friends/family one-to-one chats and unselected
// groups never leave the phone — and batches them here:
//
//   POST /api/whatsapp/listener-sync
//   Authorization: Bearer ctw_<43-char base64url secret>
//   { "messages": [{ group, sender, text, timestamp_ms, urgent, dedupe_key }] }
//
// Security shape (see migration 0029):
//   - Tokens are per-user, scoped to 'whatsapp:sync' only, shown once at
//     creation, and stored ONLY as SHA-256 hashes. A database leak does not
//     hand anyone a working token (256-bit random secret, hash lookup).
//   - The owner is derived from the token row server-side. The client never
//     sends a user id, and any extra fields are rejected (strict schema).
//   - Raw captured text is NOT stored. The batch is digested in memory and
//     only the digest (announcements with short quotes, topics, material
//     pointers) plus salted dedupe hashes are kept.
//   - The client's `urgent` flag is advisory only (it already fired the
//     on-phone ASAP alert). The server re-judges urgency/false alarms with
//     the same digest rules; it never trusts the flag for storage.
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  buildDigestFromMessages,
  type WhatsAppDigest,
  type WhatsAppMessage,
} from './whatsapp-digest';

export const LISTENER_TOKEN_PREFIX = 'ctw_';
export const LISTENER_SCOPE = 'whatsapp:sync';
export const LISTENER_SYNC_PATH = '/api/whatsapp/listener-sync';
/** Listener batches at most 100; anything bigger is not our client. */
export const MAX_SYNC_MESSAGES = 100;
export const MAX_SYNC_BODY_BYTES = 1024 * 1024;

const TOKEN_RE = /^ctw_[A-Za-z0-9_-]{43}$/;

export function generateListenerToken(): string {
  return LISTENER_TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

export function isListenerTokenFormat(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_RE.test(value);
}

/** Only this hash is ever stored or looked up. */
export function hashListenerToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Extract a well-formed listener token from an Authorization header. */
export function bearerListenerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match || !isListenerTokenFormat(match[1])) return null;
  return match[1];
}

// ------------------------------------------------------------------ schema

const cleanText = (max: number) =>
  z
    .string()
    .transform((value) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim())
    .pipe(z.string().min(1).max(max));

export const listenerMessageSchema = z
  .object({
    group: cleanText(200),
    sender: z
      .union([cleanText(80), z.null()])
      .optional()
      .transform((value) => value ?? null),
    text: cleanText(2000),
    timestamp_ms: z.number().int().positive(),
    urgent: z.boolean().optional().default(false),
    dedupe_key: z.string().trim().min(1).max(128),
  })
  .strict();

export const listenerSyncSchema = z
  .object({
    messages: z.array(listenerMessageSchema).min(1).max(MAX_SYNC_MESSAGES),
  })
  .strict();

export type ListenerMessage = z.infer<typeof listenerMessageSchema>;

/**
 * MacroDroid-friendly single-notification payload.
 *
 * MacroDroid magic text ({not_title}, {notification}) is substituted raw, so
 * a quote/newline in a WhatsApp message can break hand-written JSON. Form
 * encoding avoids that: MacroDroid sends title/text as form fields and the
 * values are URL-encoded by the HTTP action. A simple JSON {title,text}
 * shape is also accepted for other automation apps.
 *
 * WhatsApp group notifications usually carry the group as the title and
 * "Sender: message" as the text. We split that prefix when it looks like a
 * sender; otherwise sender stays null (unknown, never invented).
 */
const simpleNotificationSchema = z
  .object({
    title: cleanText(200),
    text: cleanText(2000),
    sub_text: z.union([cleanText(200), z.null()]).optional(),
    timestamp_ms: z.number().int().positive().optional(),
  })
  .strict();

function simpleToMessage(input: z.infer<typeof simpleNotificationSchema>, nowMs: number): ListenerMessage {
  let sender: string | null = null;
  let text = input.text;
  const prefix = /^([^:\n]{1,80}):\s+([\s\S]+)$/.exec(text);
  if (prefix && !/^(https?|www\.)/i.test(prefix[1].trim())) {
    sender = prefix[1].trim();
    text = prefix[2].trim();
  }
  const timestamp = input.timestamp_ms ?? nowMs;
  return listenerMessageSchema.parse({
    group: input.title,
    sender,
    text,
    timestamp_ms: timestamp,
    urgent: false,
    dedupe_key: createHash('sha256')
      .update([input.title, sender ?? '', text, String(timestamp)].join('|'), 'utf8')
      .digest('hex')
      .slice(0, 32),
  });
}

export function parseListenerSyncBody(
  raw: string,
  contentType: string | null,
  nowMs: number,
): { messages: ListenerMessage[] } | null {
  const type = (contentType ?? '').toLowerCase();
  if (type.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(raw);
    const allowed = new Set(['title', 'text', 'sub_text', 'timestamp_ms']);
    for (const key of params.keys()) if (!allowed.has(key)) return null;
    const ts = params.get('timestamp_ms');
    const parsed = simpleNotificationSchema.safeParse({
      title: params.get('title') ?? '',
      text: params.get('text') ?? '',
      sub_text: params.get('sub_text') || undefined,
      timestamp_ms: ts ? Number(ts) : undefined,
    });
    return parsed.success ? { messages: [simpleToMessage(parsed.data, nowMs)] } : null;
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  const batch = listenerSyncSchema.safeParse(body);
  if (batch.success) return batch.data;
  const simple = simpleNotificationSchema.safeParse(body);
  return simple.success ? { messages: [simpleToMessage(simple.data, nowMs)] } : null;
}

/**
 * Timestamp sanity, kept out of the schema so tests can pin `now`.
 * The on-device queue can legitimately hold days-old messages (phone off,
 * no network), so the past window is generous; the future window is not.
 */
export function timestampPlausible(timestampMs: number, nowMs: number): boolean {
  const DAY = 24 * 60 * 60 * 1000;
  return timestampMs <= nowMs + DAY && timestampMs >= nowMs - 180 * DAY;
}

// ------------------------------------------------------------------ dedupe

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Server-side dedupe identity for one captured message. Salted with the
 * owner's id so hashes are not comparable across users, and computed from
 * content (not the client's dedupe_key alone) so a buggy/malicious client
 * cannot suppress a real announcement by reusing a key for different text.
 * The listener's own dedupe is group+sender+text, so a genuine repost of
 * the same announcement on a later day is also treated as a duplicate —
 * that matches the on-device behaviour and keeps digests clean. Rows are
 * pruned after 30 days by the ingest RPC, after which a repost counts again.
 */
export function listenerDedupeHash(userId: string, message: ListenerMessage): string {
  return createHash('sha256')
    .update(
      [userId, normalize(message.group), normalize(message.sender ?? ''), normalize(message.text)].join('|'),
      'utf8',
    )
    .digest('hex');
}

// ------------------------------------------------------------------ digest

/** Lagos wall-clock label, matching export atText style. Africa/Lagos is UTC+1, no DST. */
export function lagosAtText(timestampMs: number): string {
  const lagos = new Date(timestampMs + 60 * 60 * 1000);
  const day = lagos.getUTCDate();
  const month = lagos.getUTCMonth() + 1;
  const year = lagos.getUTCFullYear();
  const hour24 = lagos.getUTCHours();
  const minute = String(lagos.getUTCMinutes()).padStart(2, '0');
  const suffix = hour24 >= 12 ? 'pm' : 'am';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${day}/${month}/${year}, ${hour12}:${minute} ${suffix}`;
}

export interface ListenerGroupDigest {
  groupName: string;
  messageCount: number;
  digest: WhatsAppDigest;
}

/**
 * One digest per group in the batch, oldest message first so corroboration
 * and corrections land in the order they were said. Senderless captures
 * (notification carried no name) are labelled honestly, never invented.
 */
export function buildListenerDigests(messages: ListenerMessage[]): ListenerGroupDigest[] {
  const byGroup = new Map<string, ListenerMessage[]>();
  for (const message of messages) {
    const list = byGroup.get(message.group) ?? [];
    list.push(message);
    byGroup.set(message.group, list);
  }
  return [...byGroup.entries()].map(([groupName, groupMessages]) => {
    const sorted = [...groupMessages].sort((a, b) => a.timestamp_ms - b.timestamp_ms);
    const structured: WhatsAppMessage[] = sorted.map((message, index) => ({
      index,
      at: new Date(message.timestamp_ms).toISOString(),
      atText: lagosAtText(message.timestamp_ms),
      sender: message.sender ?? 'Unknown sender',
      text: message.text,
      system: false,
    }));
    return {
      groupName,
      messageCount: sorted.length,
      digest: buildDigestFromMessages(structured, { groupName, source: 'listener' }),
    };
  });
}
