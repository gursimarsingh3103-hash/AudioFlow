// Storage on the phone itself (IndexedDB). Nothing here ever leaves the phone.
//  - lectures: one entry per recording (title, length, transcript, bookmarks...)
//  - mp3:      the MP3 file, stored in small pieces while recording (so nothing is lost if the app closes)
//  - pcm:      a 16 kHz copy of the sound, only used for transcription; deleted after transcribing
//  - files:    imported audio files (kept as they are)

const DB_NAME = 'audioflow';
let dbPromise;

export function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('lectures', { keyPath: 'id' });
        db.createObjectStore('mp3', { keyPath: ['id', 'seq'] });
        db.createObjectStore('pcm', { keyPath: ['id', 'seq'] });
        db.createObjectStore('files', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Storage is full or was blocked.'));
  });
}
const req2p = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const range = (id) => IDBKeyRange.bound([id, 0], [id, Infinity]);

export async function put(store, value) {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  return done(tx);
}

export async function get(store, key) {
  const db = await openDb();
  return req2p(db.transaction(store).objectStore(store).get(key));
}

export async function allLectures() {
  const db = await openDb();
  const list = await req2p(db.transaction('lectures').objectStore('lectures').getAll());
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

export async function updateLecture(id, changes) {
  const db = await openDb();
  const tx = db.transaction('lectures', 'readwrite');
  const store = tx.objectStore('lectures');
  const rec = await req2p(store.get(id));
  if (!rec) return null;
  const next = typeof changes === 'function' ? changes(rec) : { ...rec, ...changes };
  store.put(next);
  await done(tx);
  return next;
}

// All pieces of one recording, in order.
export async function pieces(store, id) {
  const db = await openDb();
  return req2p(db.transaction(store).objectStore(store).getAll(range(id)));
}

export async function deletePieces(store, id) {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(range(id));
  return done(tx);
}

export async function deleteLecture(id) {
  const db = await openDb();
  const tx = db.transaction(['lectures', 'mp3', 'pcm', 'files'], 'readwrite');
  tx.objectStore('lectures').delete(id);
  tx.objectStore('mp3').delete(range(id));
  tx.objectStore('pcm').delete(range(id));
  tx.objectStore('files').delete(id);
  return done(tx);
}

// The recording as one playable file (MP3, or the imported file).
export async function audioBlob(id) {
  const file = await get('files', id);
  if (file) return file.blob;
  const parts = await pieces('mp3', id);
  if (!parts.length) return null;
  return new Blob(parts.map((p) => p.data), { type: 'audio/mpeg' });
}
