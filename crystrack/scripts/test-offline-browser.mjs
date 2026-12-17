/** Loopback-only browser checks for the active shell and legacy vault storage. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const publicFile = name => readFileSync(new URL('../public/' + name, import.meta.url));
const routes = new Map([
  ['/sw.js', ['text/javascript', publicFile('sw.js')]],
  ['/offline.html', ['text/html', publicFile('offline.html')]],
  ['/offline-workspace.js', ['text/javascript', publicFile('offline-workspace.js')]],
  ['/cached-page', ['text/html', '<h1>Previously opened page</h1>']],
  ['/cached-page?intent=synthetic', ['text/html', '<h1>Query action</h1>']],
  ['/auth', ['text/html', '<h1>Authentication</h1>']],
  ['/sign-in-test', ['text/html', '<h1>Online sign-in</h1>']],
  ['/api/private', ['application/json', '{"marker":"SYNTHETIC_PRIVATE_RESPONSE"}']],
]);
let originReachable = true;
const server = createServer((request, response) => {
  if (!originReachable) {
    // Chromium's page offline setting may not propagate to a restarted worker.
    // Cut the origin transport as well, so any actual network fetch rejects.
    request.socket.destroy();
    return;
  }
  if (request.url === '/redirect-to-auth') {
    response.writeHead(302, { Location: '/auth' }).end();
    return;
  }
  const route = routes.get(request.url);
  if (!route) {
    response.writeHead(404).end('Not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': route[0], 'Cache-Control': 'no-store' }).end(route[1]);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
let phase = 'launch Chromium';
try {
  const executablePath = process.env.CRYSTRACK_CHROMIUM_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  phase = 'install worker and cache visited page';
  await page.goto(origin + '/cached-page');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await page.reload();
  await page.getByRole('heading', { name: 'Previously opened page' }).waitFor();
  assert.equal(await page.evaluate(async () => (await fetch('/api/private')).status), 200);
  await page.waitForFunction(async () => Boolean(await caches.match('/cached-page')));
  await page.goto(origin + '/cached-page?intent=synthetic');
  await page.getByRole('heading', { name: 'Query action' }).waitFor();
  await page.goto(origin + '/redirect-to-auth');
  await page.getByRole('heading', { name: 'Authentication' }).waitFor();
  await page.goto(origin + '/cached-page');

  originReachable = false;
  await context.setOffline(true);
  phase = 'reload cached page while disconnected';
  await page.reload();
  await page.getByRole('heading', { name: 'Previously opened page' }).waitFor();
  assert.equal(await page.evaluate(async () => fetch('/api/private').then(() => false, () => true)), true);
  phase = 'open an uncached route while disconnected';
  await page.goto(origin + '/never-visited');
  await page.getByRole('link', { name: 'Try again' }).waitFor();
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  assert.deepEqual(await page.evaluate(async () => {
    const cachesAndKeys = await Promise.all((await caches.keys()).map(async name => (await (await caches.open(name)).keys())));
    return cachesAndKeys.flat().map(request => new URL(request.url).pathname).sort();
  }), ['/cached-page', '/offline.html']);
  phase = 'clear app shell while disconnected';
  await page.evaluate(() => navigator.serviceWorker.controller.postMessage({ type: 'crystrack-clear-shell' }));
  await page.waitForFunction(async () => !(await caches.match('/cached-page')));
  await page.goto(origin + '/cached-page');
  await page.getByRole('link', { name: 'Try again' }).waitFor();
  phase = 'evict all caches and use built-in recovery';
  await page.evaluate(async () => {
    for (const cache of await caches.keys()) await caches.delete(cache);
  });
  const emptyCacheResponse = await page.goto(origin + '/never-visited');
  assert.equal(emptyCacheResponse.status(), 503);
  assert.equal(emptyCacheResponse.fromServiceWorker(), true);
  await page.getByRole('heading', { name: 'CrysTrack is offline' }).waitFor();
  await page.getByRole('link', { name: 'Try again' }).waitFor();
  originReachable = true;
  await context.setOffline(false);
  phase = 'reconnect and verify sign-in';
  assert.equal((await page.goto(origin + '/never-visited')).status(), 404);
  await page.goto(origin + '/sign-in-test');
  await page.getByRole('heading', { name: 'Online sign-in' }).waitFor();
  console.log('PASS: a cached page reloads offline, an uncached page offers recovery, private API results stay network-only, and sign-in opens on reconnect.');

  // The legacy vault is loaded only when Settings needs it. Test its stored
  // records independently of the network-first public recovery page.
  phase = 'read and verify encrypted vault';
  await page.addScriptTag({ url: origin + '/offline-workspace.js' });
  const vault = await page.evaluate(async () => {
    const api = window.CrysTrackOfflineVault;
    const owner = '11111111-1111-4111-8111-111111111111';
    const passphrase = 'synthetic offline vault passphrase';
    const snapshot = {
      version: 1, owner, timezone: 'Africa/Lagos', day: '2026-11-12', savedAt: new Date().toISOString(),
      tasks: [{ title: 'SYNTHETIC_OFFLINE_TASK' }], goals: [{ title: 'SYNTHETIC_OFFLINE_GOAL' }],
      assignments: [{ title: 'SYNTHETIC_OFFLINE_ASSIGNMENT' }],
      wealth: { summary: { availableBalance: '30000.00' } }, source: null, pending: [], journal: [],
    };
    await api.saveSnapshot(snapshot, passphrase);
    const readEnvelope = () => new Promise((resolve, reject) => {
      const open = indexedDB.open('crystrack-secure-workspace-v1', 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const read = db.transaction('state').objectStore('state').get('vault');
        read.onsuccess = () => { db.close(); resolve(read.result); };
        read.onerror = () => { db.close(); reject(read.error); };
      };
    });
    const envelope = await readEnvelope();
    const wrongPass = await api.saveSnapshot(snapshot, 'wrong synthetic passphrase').then(() => false, () => true);
    const otherOwner = await api.saveSnapshot({ ...snapshot, owner: 'unrelated-account' }, passphrase).then(() => false, () => true);
    const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: decode(envelope.salt), iterations: 250000, hash: 'SHA-256' },
      material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const decrypted = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(envelope.iv) }, key, decode(envelope.ciphertext))));
    const unchanged = JSON.stringify(await readEnvelope()) === JSON.stringify(envelope);
    await api.removeLocalWorkspace();
    return { authenticated: JSON.stringify(snapshot) === JSON.stringify(decrypted), plaintextOnDisk: JSON.stringify(envelope).includes('SYNTHETIC_OFFLINE_'),
      wrongPass, otherOwner, unchanged, removed: !(await api.hasLocalRecord()) };
  });
  assert.deepEqual(vault, { authenticated: true, plaintextOnDisk: false, wrongPass: true, otherOwner: true, unchanged: true, removed: true });
  assert.deepEqual(errors, []);
  console.log('PASS: Chromium IndexedDB and WebCrypto preserve the encrypted legacy snapshot; wrong credentials and foreign accounts leave it unchanged.');

} catch (error) {
  if (process.env.GITHUB_ACTIONS === 'true') {
    const detail = `${phase}: ${String(error).slice(0, 1000)}`.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    console.error(`::error file=crystrack/scripts/test-offline-browser.mjs::${detail}`);
  }
  throw error;
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
