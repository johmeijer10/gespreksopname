// Opslag in IndexedDB: alles blijft op dit apparaat.
// meetings: metadata + transcript. chunks: stukjes audio (elke paar seconden weggeschreven).
const DB_NAME = 'gespreksopname';
let dbPromise;

function db() {
  return (dbPromise ||= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('meetings', { keyPath: 'id' });
      const c = d.createObjectStore('chunks', { autoIncrement: true });
      c.createIndex('meeting', 'meetingId');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

const wrap = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

async function run(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let out;
    Promise.resolve(fn(t)).then((v) => { out = v; }, reject);
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const listMeetings = async () => {
  const all = await run('meetings', 'readonly', (t) => wrap(t.objectStore('meetings').getAll()));
  return all.sort((a, b) => b.createdAt - a.createdAt);
};

export const getMeeting = (id) => run('meetings', 'readonly', (t) => wrap(t.objectStore('meetings').get(id)));

export const putMeeting = (m) => run('meetings', 'readwrite', (t) => wrap(t.objectStore('meetings').put(m)));

export const addChunk = (meetingId, blob) =>
  run('chunks', 'readwrite', (t) => wrap(t.objectStore('chunks').add({ meetingId, blob })));

export async function getAudio(id, mime) {
  const rows = await run('chunks', 'readonly', (t) => wrap(t.objectStore('chunks').index('meeting').getAll(id)));
  return new Blob(rows.map((r) => r.blob), { type: mime || rows[0]?.blob?.type || 'audio/webm' });
}

// Audio van een gesprek in één keer vervangen (na knippen). Oude stukjes worden echt verwijderd.
export async function replaceAudio(id, blob) {
  await run('chunks', 'readwrite', async (t) => {
    const st = t.objectStore('chunks');
    const keys = await wrap(st.index('meeting').getAllKeys(id));
    keys.forEach((k) => st.delete(k));
    st.add({ meetingId: id, blob });
  });
}

export async function deleteMeeting(id) {
  await run(['meetings', 'chunks'], 'readwrite', async (t) => {
    const keys = await wrap(t.objectStore('chunks').index('meeting').getAllKeys(id));
    keys.forEach((k) => t.objectStore('chunks').delete(k));
    t.objectStore('meetings').delete(id);
  });
}

// Opnames die nog "bezig" stonden (browser gecrasht, accu leeg): audio is bewaard, status herstellen.
export async function recoverInterrupted() {
  const all = await listMeetings();
  for (const m of all) {
    if (m.status === 'recording') {
      m.status = 'onderbroken';
      await putMeeting(m);
    }
  }
}

export async function usage() {
  try {
    const e = await navigator.storage.estimate();
    return { used: e.usage || 0, quota: e.quota || 0 };
  } catch { return null; }
}

export async function requestPersistence() {
  try { return await navigator.storage.persist(); } catch { return false; }
}
