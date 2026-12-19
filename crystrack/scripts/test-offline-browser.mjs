/** Loopback-only browser checks for the active shell and legacy vault storage. */
import assert from 'node:assert/strict';
import { waitForBrowserCondition } from './wait-for-browser-condition.mjs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import ts from 'typescript';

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
const financeRequests = [];
const acceptedFinanceIds = new Set();
const server = createServer(async (request, response) => {
  if (!originReachable) {
    // Chromium's page offline setting may not propagate to a restarted worker.
    // Cut the origin transport as well, so any actual network fetch rejects.
    request.socket.destroy();
    return;
  }
  if (request.method === 'POST' && request.url === '/api/finance/entries') {
    let input;
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      response.writeHead(400).end();
      return;
    }
    financeRequests.push(input);
    if (input.amount === '1.001') {
      response.writeHead(400).end();
      return;
    }
    acceptedFinanceIds.add(input.requestId);
    response.writeHead(201).end();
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
  await waitForBrowserCondition(page, async () => Boolean(await caches.match('/cached-page')), 'Navigation shell was never cached');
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
  await waitForBrowserCondition(page, async () => !(await caches.match('/cached-page')), 'Navigation shell was never cleared');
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

  // Same-origin tabs run the actual outbox engine against a synthetic HTTP endpoint.
  phase = 'persist a failed outbox capture';
  const compile = name => ts.transpileModule(readFileSync(new URL('../src/lib/' + name, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const engine = compile('offline-first.ts');
  const sealing = compile('offline-seal.ts');
  const installEngine = async (target, owner) => {
    await target.addScriptTag({ content: `(() => {
      const seal = (() => { const exports = {}; ${sealing}\n return exports; })();
      const exports = {};
      const require = name => name === './offline-seal' ? seal : {isRestrictedPreview: () => false};
      ${engine}\nwindow.offlineTest = exports; })()` });
    await target.evaluate(id => window.offlineTest.setOfflineOwner(id), owner);
  };
  const owner = '11111111-1111-4111-8111-111111111111';
  const otherOwner = '22222222-2222-4222-8222-222222222222';
  await installEngine(page, owner);
  const requestId = '33333333-3333-4333-8333-333333333333';
  const date = '2026-11-12T22:30:00.000Z';
  assert.equal(await page.evaluate(async ({ requestId, date }) => window.offlineTest.queueMutation('POST', '/api/finance/entries',
    { requestId, date, amount: '1.001', flowKind: 'expense' }), { requestId, date }), true);
  await waitForBrowserCondition(page, async () => (await window.offlineTest.outboxStatus()).failed === 1, 'Initial rejection never persisted');
  phase = 'seal existing active reads and rejected captures';
  const passphrase = 'synthetic durable outbox passphrase';
  await page.evaluate(async pass => {
    await window.offlineTest.cacheRead('/api/wealth', { marker: 'SYNTHETIC_SEALED_WEALTH' });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const request = key === undefined ? put.call(this, value) : put.call(this, value, key);
      if (this.name === 'reads' && value?.verifier) this.transaction.abort();
      return request;
    };
    try {
      await window.offlineTest.unlockOfflineProtection(pass);
      return false;
    } catch {
      const [entry] = await window.offlineTest.failedCaptures();
      return entry?.body.amount === '1.001' && await window.offlineTest.offlineProtectionStatus() === 'off';
    } finally {
      IDBObjectStore.prototype.put = put;
    }
  }, passphrase).then(result => assert.equal(result, true, 'Interrupted encryption must preserve the original capture.'));
  await page.evaluate(async pass => {
    await window.offlineTest.unlockOfflineProtection(pass);
  }, passphrase);
  const encrypted = await page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('crystrack-offline-first-v1', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const values = await Promise.all(['outbox','reads'].map(store => new Promise((resolve, reject) => {
        const request = database.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      })));
      return {
        persistedPayloads: values.flat().filter(record => record.envelope?.sealed instanceof ArrayBuffer).length,
        markerLeaked: JSON.stringify(values).includes('SYNTHETIC_SEALED_WEALTH'),
        financeLeaked: JSON.stringify(values).includes('1.001'),
      };
    } finally {
      database.close();
    }
  });
  assert.deepEqual(encrypted, { persistedPayloads: 2, markerLeaked: false, financeLeaked: false });
  await page.evaluate(() => window.offlineTest.setOfflineOwner(null));

  phase = 'restore the session and correct a rejected capture across tabs';
  const reopened = await context.newPage();
  await page.close();
  await reopened.goto(origin + '/cached-page');
  // A null owner at cold start must leave the stored capture untouched
  // while the session resolves. Opening IndexedDB would start a purge.
  await reopened.evaluate(() => {
    const open = indexedDB.open.bind(indexedDB);
    window.outboxOpens = 0;
    indexedDB.open = (name, version) => {
      if (name === 'crystrack-offline-first-v1') window.outboxOpens++;
      return open(name, version);
    };
  });
  await installEngine(reopened, null);
  assert.equal(await reopened.evaluate(() => window.outboxOpens), 0);
  await reopened.evaluate(id => window.offlineTest.setOfflineOwner(id), otherOwner);
  assert.deepEqual(await reopened.evaluate(() => window.offlineTest.outboxStatus()), { pending: 0, failed: 0 });
  assert.equal(await reopened.evaluate(() => window.offlineTest.cachedRead('/api/wealth')), undefined);
  await reopened.evaluate(id => window.offlineTest.setOfflineOwner(id), owner);
  assert.equal(await reopened.evaluate(() => window.offlineTest.offlineProtectionStatus()), 'locked');
  assert.deepEqual(await reopened.evaluate(() => window.offlineTest.outboxStatus()), { pending: 1, failed: 0 });
  assert.equal(await reopened.evaluate(() => window.offlineTest.unlockOfflineProtection('wrong synthetic passphrase').then(() => true, () => false)), false);
  await reopened.evaluate(pass => window.offlineTest.unlockOfflineProtection(pass), passphrase);
  assert.deepEqual(await reopened.evaluate(() => window.offlineTest.cachedRead('/api/wealth')), { marker: 'SYNTHETIC_SEALED_WEALTH' });
  const tab = await context.newPage();
  await tab.goto(origin + '/cached-page');
  await installEngine(tab, owner);
  await tab.evaluate(key => {
    window.sawOutboxSignal = false;
    addEventListener('storage', event => { if (event.key === key) window.sawOutboxSignal = true; });
  }, 'crystrack-outbox-change');
  const entry = await reopened.evaluate(async () => (await window.offlineTest.failedCaptures())[0]);
  assert.equal(entry.body.date, date);
  const sent = reopened.waitForResponse(response => response.url() === origin + '/api/finance/entries' && response.status() === 201);
  await reopened.evaluate(item => window.offlineTest.resolveFailedCapture(item, 'retry', '1.01'), entry);
  await sent;
  await tab.waitForFunction(() => window.sawOutboxSignal);
  await waitForBrowserCondition(reopened, async () => {
    const status = await window.offlineTest.outboxStatus();
    return status.pending === 0 && status.failed === 0;
  }, 'Corrected capture never left the outbox');
  assert.ok(financeRequests.some(input => input.amount === '1.001'));
  assert.ok(financeRequests.some(input => input.amount === '1.01'));
  assert.ok(financeRequests.every(input => input.requestId === requestId && input.date === date));
  assert.deepEqual([...acceptedFinanceIds], [requestId]);
  await tab.evaluate(id => window.offlineTest.setOfflineOwner(id), otherOwner);
  assert.equal(await tab.evaluate(item => window.offlineTest.resolveFailedCapture(item, 'dismiss').then(() => false, () => true), entry), true);
  await reopened.close();
  await tab.close();
  console.log('PASS: encrypted active reads and rejected finance survive page closure and unresolved session startup, retain capture metadata and deny foreign recovery.');

  phase = 'restart Chromium with sealed pending captures';
  const profile = mkdtempSync(join(tmpdir(), 'crystrack-synthetic-offline-'));
  const launchProfile = () => chromium.launchPersistentContext(profile, {
    headless: true, ...(executablePath ? { executablePath } : {}),
  });
  let persistent;
  try {
    persistent = await launchProfile();
    let workspace = persistent.pages()[0];
    await workspace.goto(origin + '/cached-page');
    await installEngine(workspace, owner);
    await workspace.evaluate(pass => window.offlineTest.unlockOfflineProtection(pass), passphrase);
    assert.equal(await workspace.evaluate(({ requestId, date }) => window.offlineTest.queueMutation('POST', '/api/finance/entries',
      { requestId, date, amount: '1.001', flowKind: 'expense' }), { requestId, date }), true);
    await waitForBrowserCondition(workspace, async () => (await window.offlineTest.outboxStatus()).failed === 1, 'Rejection never persisted before browser shutdown');
    await persistent.close();
    persistent = await launchProfile();
    workspace = persistent.pages()[0];
    await workspace.goto(origin + '/cached-page');
    await installEngine(workspace, owner);
    assert.equal(await workspace.evaluate(() => window.offlineTest.offlineProtectionStatus()), 'locked');
    assert.deepEqual(await workspace.evaluate(() => window.offlineTest.outboxStatus()), { pending: 1, failed: 0 });
    assert.equal(await workspace.evaluate(() => new Promise(resolve => {
      const legacy = indexedDB.open('crystrack-offline-first-v1', 1);
      legacy.onerror = () => resolve(legacy.error?.name);
      legacy.onsuccess = () => { legacy.result.close(); resolve('Unexpected legacy open'); };
    })), 'VersionError');
    // Test the restored capture while disconnected, independently of replay.
    originReachable = false;
    await workspace.evaluate(pass => window.offlineTest.unlockOfflineProtection(pass), passphrase);
    const captures = await workspace.evaluate(() => window.offlineTest.failedCaptures());
    assert.equal(captures.length, 1, 'The rejected state must be durable before any retry after browser restart');
    assert.equal(captures[0].body.date, date);
    assert.equal(captures[0].body.requestId, requestId);
  } finally {
    originReachable = true;
    await persistent?.close();
    rmSync(profile, { recursive: true, force: true });
  }
  console.log('PASS: a full browser restart retains the sealed capture and requires the owner’s passphrase, and older code cannot reopen the store.');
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
