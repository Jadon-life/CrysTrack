// Restrict server egress to the browser push services we support. A submitted
// subscription must never turn the scheduler into an arbitrary URL fetcher.
export function isSupportedPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
    const host = url.hostname.toLowerCase();
    return host === 'fcm.googleapis.com'
      || host === 'updates.push.services.mozilla.com'
      || host.endsWith('.push.services.mozilla.com')
      || host === 'web.push.apple.com'
      || host.endsWith('.notify.windows.com');
  } catch { return false; }
}

export function validPushKeys(keys: unknown): keys is { p256dh: string; auth: string } {
  if (!keys || typeof keys !== 'object') return false;
  const value = keys as Record<string, unknown>;
  const decode = (key: unknown) => typeof key === 'string' && key.length <= 88 && /^[A-Za-z0-9_-]+={0,2}$/.test(key)
    ? Buffer.from(key, 'base64url') : null;
  const publicKey = decode(value.p256dh), auth = decode(value.auth);
  return publicKey?.length === 65 && publicKey[0] === 4 && auth?.length === 16;
}
