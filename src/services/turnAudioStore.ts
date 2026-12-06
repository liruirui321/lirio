const DB_NAME = 'lirio-turn-audio-v1';
const STORE_NAME = 'clips';
const MAX_STORED_CLIPS = 120;

interface StoredClip {
  id: string;
  wav: ArrayBuffer;
  createdAt: number;
}

function openClipsDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function pruneOldClips(db: IDBDatabase): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('createdAt');
      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = (countReq.result || 0) - MAX_STORED_CLIPS;
        if (excess <= 0) {
          resolve();
          return;
        }
        let deleted = 0;
        const curReq = index.openCursor();
        curReq.onsuccess = () => {
          const cur = curReq.result;
          if (!cur || deleted >= excess) {
            resolve();
            return;
          }
          cur.delete();
          deleted++;
          cur.continue();
        };
        curReq.onerror = () => resolve();
      };
      countReq.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveTurnAudio(turnId: string, wavBytes: Uint8Array): Promise<void> {
  if (!turnId || wavBytes.length < 44) return;
  const db = await openClipsDb();
  if (!db) return;
  try {
    const copy = new Uint8Array(wavBytes.byteLength);
    copy.set(wavBytes);
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const item: StoredClip = {
        id: turnId,
        wav: copy.buffer,
        createdAt: Date.now(),
      };
      store.put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    await pruneOldClips(db);
  } catch {
    // Ignore storage quota errors
  } finally {
    db.close();
  }
}

export async function loadTurnAudioBytes(turnId: string): Promise<Uint8Array | null> {
  if (!turnId) return null;
  const db = await openClipsDb();
  if (!db) return null;
  try {
    const clip = await new Promise<StoredClip | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(turnId);
      req.onsuccess = () => resolve((req.result as StoredClip | undefined) || null);
      req.onerror = () => resolve(null);
    });
    if (!clip?.wav) return null;
    return new Uint8Array(clip.wav);
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function loadTurnAudioUrl(turnId: string): Promise<string | null> {
  if (!turnId) return null;
  const db = await openClipsDb();
  if (!db) return null;
  try {
    const clip = await new Promise<StoredClip | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(turnId);
      req.onsuccess = () => resolve((req.result as StoredClip | undefined) || null);
      req.onerror = () => resolve(null);
    });
    if (!clip?.wav) return null;
    return URL.createObjectURL(new Blob([clip.wav], { type: 'audio/wav' }));
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function deleteTurnAudio(turnId: string): Promise<void> {
  if (!turnId) return;
  const db = await openClipsDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(turnId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  } finally {
    db.close();
  }
}

/** Wait for metadata if needed so WKWebView seeks reliably before play(). */
export async function seekAudioElementToSec(
  audio: HTMLAudioElement,
  targetSec: number,
): Promise<void> {
  const safeTarget = Math.max(0, targetSec);
  if (audio.readyState < 1) {
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        audio.removeEventListener('loadedmetadata', finish);
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(finish, 1500);
      audio.addEventListener('loadedmetadata', finish, { once: true });
    });
  }
  try {
    const clamped =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? Math.min(safeTarget, Math.max(0, audio.duration - 0.05))
        : safeTarget;
    audio.currentTime = clamped;
  } catch {
    // Ignore seek errors on unloaded media
  }
}
