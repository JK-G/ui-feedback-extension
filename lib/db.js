// Magazyn plików binarnych (zrzuty, nagrania) w IndexedDB.
// Wspólny dla panelu bocznego, podglądu i service workera (ten sam origin wtyczki).

const DB_NAME = 'uifb';
const STORE = 'blobs';
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const req = fn(store);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const putBlob = (key, blob) => tx('readwrite', (s) => s.put(blob, key));
export const getBlob = (key) => tx('readonly', (s) => s.get(key));
export const delBlob = (key) => tx('readwrite', (s) => s.delete(key));

export async function dataUrlToBlob(dataUrl) {
  const res = await fetch(dataUrl);
  return res.blob();
}

export const allKeys = () => tx('readonly', (s) => s.getAllKeys());
