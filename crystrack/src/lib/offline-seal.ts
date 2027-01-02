export interface OfflineEnvelope {
  version: 1;
  iv: number[];
  sealed: ArrayBuffer;
}
function additionalData(owner: string, store: string, id: string) {
  return new TextEncoder().encode(JSON.stringify(['CrysTrack offline', 1, owner, store, id]));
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
