// Urgent WhatsApp -> Telegram alert.
//
// MacroDroid/the listener only capture; CrysTrack's server digest judges
// urgency (venue change / cancellation, false alarms excluded). Only items
// the digest marked urgent are sent to the owner's linked Telegram, so
// normal group chatter stays silent. Sending is best-effort: any failure
// returns 0 and must never fail the sync itself.
import type { DigestAnnouncement } from './whatsapp-digest';

export interface UrgentAlertItem {
  groupName: string;
  announcement: DigestAnnouncement;
}

const MAX_ALERT_ITEMS = 5;
const MAX_TELEGRAM_TEXT = 3500;

export function formatUrgentTelegramText(items: UrgentAlertItem[]): string | null {
  const urgent = items.filter((i) => i.announcement.urgent && !i.announcement.falseAlarm);
  if (urgent.length === 0) return null;
  const lines = ['🚨 CrysTrack urgent — WhatsApp'];
  for (const { groupName, announcement } of urgent.slice(0, MAX_ALERT_ITEMS)) {
    lines.push(
      '',
      `Group: ${groupName}`,
      `"${announcement.quote}"`,
      `Trust: ${announcement.label}${announcement.sender ? ` · from ${announcement.sender}` : ''}`,
    );
  }
  if (urgent.length > MAX_ALERT_ITEMS) {
    lines.push('', `+${urgent.length - MAX_ALERT_ITEMS} more urgent item(s) in CrysTrack History.`);
  }
  const text = lines.join('\n');
  return text.length > MAX_TELEGRAM_TEXT ? `${text.slice(0, MAX_TELEGRAM_TEXT - 1)}…` : text;
}

// Minimal structural shape of the Supabase admin client used here.
type TelegramAdmin = { from(table: string): any };

/** Returns 1 when one combined Telegram message was sent, else 0. Never throws. */
export async function sendUrgentTelegramAlert(
  admin: TelegramAdmin,
  userId: string,
  items: UrgentAlertItem[],
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  try {
    const text = formatUrgentTelegramText(items);
    if (!text) return 0;
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) return 0;
    const { data: connection } = await admin
      .from('telegram_connections')
      .select('chat_id')
      .eq('user_id', userId)
      .eq('is_active', true)
      .maybeSingle();
    if (!connection?.chat_id) return 0;
    const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: connection.chat_id, text }),
    });
    return response.ok ? 1 : 0;
  } catch {
    return 0;
  }
}
