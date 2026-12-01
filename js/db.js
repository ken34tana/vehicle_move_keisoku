// IndexedDB（iPhone の中のデータベース）への保存。外部には一切送らない。
//
// records：記録 1 回ごとの見出し（開始時刻・長さ・ピークなど）
// chunks ：記録の中身。約 1 秒ごとにまとめて保存（[recordId, seq] で引く）
// runs   ：0-100・0-400 の結果（段階 2 で使う）

const DB_NAME = 'vmk';
const DB_VER = 1;
let dbp = null;

export function openDb() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('records')) {
        db.createObjectStore('records', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('chunks')) {
        const s = db.createObjectStore('chunks', { keyPath: ['recordId', 'seq'] });
        s.createIndex('byRecord', 'recordId');
      }
      if (!db.objectStoreNames.contains('runs')) {
        db.createObjectStore('runs', { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('保存が中断されました'));
  });
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function addRecord(rec) {
  const db = await openDb();
  const tx = db.transaction('records', 'readwrite');
  const id = await reqP(tx.objectStore('records').add(rec));
  await done(tx);
  return id;
}

export async function putRecord(rec) {
  const db = await openDb();
  const tx = db.transaction('records', 'readwrite');
  tx.objectStore('records').put(rec);
  await done(tx);
}

export async function getRecord(id) {
  const db = await openDb();
  return reqP(db.transaction('records').objectStore('records').get(id));
}

export async function listRecords() {
  const db = await openDb();
  const all = await reqP(db.transaction('records').objectStore('records').getAll());
  return all.sort((a, b) => b.startedAt - a.startedAt);
}

export async function addChunk(chunk) {
  const db = await openDb();
  const tx = db.transaction('chunks', 'readwrite');
  tx.objectStore('chunks').put(chunk);
  await done(tx);
}

// 記録の全行（seq 順）
export async function getRows(recordId) {
  const db = await openDb();
  const idx = db.transaction('chunks').objectStore('chunks').index('byRecord');
  const chunks = await reqP(idx.getAll(IDBKeyRange.only(recordId)));
  chunks.sort((a, b) => a.seq - b.seq);
  const rows = [];
  for (const c of chunks) for (const r of c.rows) rows.push(r);
  return rows;
}

export async function deleteRecord(id) {
  const db = await openDb();
  const tx = db.transaction(['records', 'chunks'], 'readwrite');
  tx.objectStore('records').delete(id);
  const store = tx.objectStore('chunks');
  const req = store.index('byRecord').getAllKeys(IDBKeyRange.only(id));
  // 同じ処理の中で消す（await を挟むと古い Safari で処理が閉じてしまうため、コールバックで）
  req.onsuccess = () => {
    for (const k of req.result) store.delete(k);
  };
  await done(tx);
}

// 端末のストレージを「消されにくい」扱いにしてもらう（対応していれば）
export async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch (_) {
    /* 対応していない */
  }
  return false;
}

// ---- 0-100・0-400 の結果 ----
export async function addRun(run) {
  const db = await openDb();
  const tx = db.transaction('runs', 'readwrite');
  const id = await reqP(tx.objectStore('runs').add(run));
  await done(tx);
  return id;
}

export async function listRuns() {
  const db = await openDb();
  const all = await reqP(db.transaction('runs').objectStore('runs').getAll());
  return all.sort((a, b) => b.at - a.at);
}

export async function deleteRun(id) {
  const db = await openDb();
  const tx = db.transaction('runs', 'readwrite');
  tx.objectStore('runs').delete(id);
  await done(tx);
}
