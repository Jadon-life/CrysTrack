// The passphrase is supplied on this device. Neither it nor the derived
// key is written to browser storage or sent to the server.
export interface OfflineEnvelope {
  version: 1;
  iv: number[];
  sealed: ArrayBuffer;
}
export interface OfflineProtection {
  key: string;
  owner: string;
  salt: number[];
  verifier: OfflineEnvelope;
}

export function offlineProtectionKey(owner: string) {
  return `device-protection\n${owner}`;
}

function additionalData(owner: string, store: string, id: string) {
  return new TextEncoder().encode(JSON.stringify(['CrysTrack offline', 1, owner, store, id]));
}

export async function deriveOfflineKey(passphrase: string, salt: Uint8Array) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function sealOffline<T>(key: CryptoKey, owner: string, store: string, id: string, data: T): Promise<OfflineEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additionalData(owner, store, id) },
    key, new TextEncoder().encode(JSON.stringify(data)));
  return { version: 1, iv: Array.from(iv), sealed };
}

export async function unsealOffline<T>(key: CryptoKey, owner: string, store: string, id: string, envelope: OfflineEnvelope): Promise<T> {
  if (envelope.version !== 1 || envelope.iv.length !== 12) throw new Error('Invalid offline data format.');
  const value = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(envelope.iv), additionalData: additionalData(owner, store, id) },
    key, envelope.sealed);
  return JSON.parse(new TextDecoder().decode(value)) as T;
}

export function sameStoredOfflineValue(left: unknown, right: unknown) {
  // Byte comparison matters when replacing encrypted records across tabs.
  const serialize = (value: unknown) => JSON.stringify(value, (_key, field: unknown) =>
    field instanceof ArrayBuffer ? Array.from(new Uint8Array(field)) : field);
  return serialize(left) === serialize(right);
}
