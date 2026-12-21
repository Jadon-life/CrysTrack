// Only an explicit, authenticated Enable Push operation writes this minimal
// device consent marker. No titles, reminders or credentials are stored here.
const DATABASE = 'crystrack-push-consent';
const STORE = 'owner';
export async function setPushOwner(ownerId: string | null, expectedOwner?: string | null): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('Device storage is unavailable for private Push setup.')); return; }
    const request = indexedDB.open(DATABASE, 1);
    const timer = setTimeout(() => reject(new Error('Device Push settings could not be saved.')), 5000);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onerror = () => { clearTimeout(timer); reject(new Error('Device Push settings could not be saved.')); };
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      let changed = false;
      const current = store.get('current');
      current.onsuccess = () => {
        if (expectedOwner && current.result?.ownerId && current.result.ownerId !== expectedOwner) return;
        if (ownerId) store.put({ ownerId, enabled: true }, 'current'); else store.delete('current');
        changed = true;
      };
      transaction.oncomplete = () => { clearTimeout(timer); database.close(); resolve(changed); };
      transaction.onerror = transaction.onabort = () => { clearTimeout(timer); database.close(); reject(new Error('Device Push settings could not be saved.')); };
    };
  });
}

export async function readPushOwner(): Promise<{ ownerId: string; enabled: true } | null> {
  return new Promise(resolve => {
    if (typeof indexedDB === 'undefined') { resolve(null); return; }
    const request = indexedDB.open(DATABASE, 1);
    const timer = setTimeout(() => resolve(null), 5000);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onerror = () => { clearTimeout(timer); resolve(null); };
    request.onsuccess = () => {
      const database = request.result;
      try {
        const transaction = database.transaction(STORE, 'readonly');
        const current = transaction.objectStore(STORE).get('current');
        current.onsuccess = () => {
          clearTimeout(timer);
          resolve(current.result?.enabled === true && typeof current.result.ownerId === 'string' ? current.result : null);
        };
        current.onerror = () => { clearTimeout(timer); resolve(null); };
        transaction.oncomplete = transaction.onabort = () => database.close();
      } catch { clearTimeout(timer); database.close(); resolve(null); }
    };
  });
}
