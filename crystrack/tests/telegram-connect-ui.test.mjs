import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const panel = fs.readFileSync('src/components/settings/telegram-connect.tsx', 'utf8');
const settings = fs.readFileSync('src/app/settings/page.tsx', 'utf8');
const digest = fs.readFileSync('src/components/whatsapp/whatsapp-digest-panel.tsx', 'utf8');

test('telegram panel shows status and connect/disconnect via existing APIs', () => {
  assert.match(panel, /\/api\/telegram\/status/);
  assert.match(panel, /\/api\/telegram\/connect/);
  assert.match(panel, /method: 'DELETE'/);
  assert.match(panel, /Connected/);
  assert.match(panel, /Not connected/);
  assert.match(panel, /Connect Telegram/);
  assert.match(panel, /Disconnect/);
});

test('telegram panel opens returned personal link and explains zip flow', () => {
  assert.match(panel, /window\.open\(data\.url/);
  assert.match(panel, /Export chat/);
  assert.match(panel, /Without media/);
  assert.match(panel, /share the \.zip to the bot/);
  assert.doesNotMatch(panel, /TELEGRAM_BOT_TOKEN|t\.me\//);
});

test('telegram panel is visible in Settings reminders and History WhatsApp digest', () => {
  assert.match(settings, /TelegramConnectPanel/);
  assert.match(digest, /TelegramConnectPanel/);
});
