const DB_NAME = "sheltie-db";
const DB_VERSION = 1;
const STORES = {
  profiles: "id",
  history: "key",
  review: "key",
  meta: "key",
};

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, keyPath] of Object.entries(STORES)) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath });
        }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function runTx(storeName, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let result;
        let hasResult = false;
        try {
          const req = fn(store);
          if (req && typeof req === "object" && "onsuccess" in req) {
            req.onsuccess = () => {
              result = req.result;
              hasResult = true;
            };
          }
        } catch (err) {
          reject(err);
          return;
        }
        tx.oncomplete = () => resolve(hasResult ? result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
      })
  );
}

export function dbGetAll(store) {
  return runTx(store, "readonly", (s) => s.getAll());
}

export function dbGet(store, key) {
  return runTx(store, "readonly", (s) => s.get(key));
}

export function dbPut(store, value) {
  return runTx(store, "readwrite", (s) => s.put(value));
}

export function dbDelete(store, key) {
  return runTx(store, "readwrite", (s) => s.delete(key));
}

export function dbClear(store) {
  return runTx(store, "readwrite", (s) => s.clear());
}

export function uid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const rnd = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
  return `${Date.now().toString(36)}-${rnd()}-${rnd()}-${rnd()}`;
}

function formatLocalDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function logicalDateKey(date = new Date()) {
  const d = new Date(date.getTime());
  if (d.getHours() < 4) {
    d.setDate(d.getDate() - 1);
  }
  return formatLocalDate(d);
}

export function addDaysToKey(key, days) {
  const [y, m, day] = String(key).split("-").map(Number);
  const d = new Date(y, (m || 1) - 1, day || 1);
  d.setDate(d.getDate() + days);
  return formatLocalDate(d);
}

export async function requestPersistence() {
  try {
    if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.persist === "function") {
      return await navigator.storage.persist();
    }
  } catch {
    return false;
  }
  return false;
}

export async function exportBackup() {
  const [profiles, history, review] = await Promise.all([
    dbGetAll("profiles"),
    dbGetAll("history"),
    dbGetAll("review"),
  ]);
  return {
    app: "sheltie",
    version: 1,
    exportedAt: new Date().toISOString(),
    profiles,
    history,
    review,
  };
}

export function validateBackup(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error("バックアップデータの形式が正しくありません。");
  }
  if (obj.app !== "sheltie") {
    throw new Error("別のアプリのデータです（app名が一致しません）。");
  }
  if (obj.version !== 1) {
    throw new Error("対応していないバックアップのバージョンです。");
  }
  if (!Array.isArray(obj.profiles)) {
    throw new Error("プロフィールデータが配列ではありません。");
  }
  if (!Array.isArray(obj.history)) {
    throw new Error("学習履歴データが配列ではありません。");
  }
  if (!Array.isArray(obj.review)) {
    throw new Error("復習データが配列ではありません。");
  }
  return {
    exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : "",
    profileCount: obj.profiles.length,
    historyCount: obj.history.length,
    reviewCount: obj.review.length,
  };
}

function toTimestamp(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val) {
    const parsed = Date.parse(val);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

export async function importBackup(obj, mode = "merge") {
  validateBackup(obj);
  if (mode !== "merge" && mode !== "replace") {
    throw new Error("インポートモードが不正です。");
  }

  const db = await openDB();

  if (mode === "replace") {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["profiles", "history", "review", "meta"], "readwrite");
      const profilesStore = tx.objectStore("profiles");
      const historyStore = tx.objectStore("history");
      const reviewStore = tx.objectStore("review");
      const metaStore = tx.objectStore("meta");

      profilesStore.clear();
      historyStore.clear();
      reviewStore.clear();
      metaStore.clear();

      let count = 0;
      for (const item of obj.profiles) {
        if (item && item.id) {
          profilesStore.put(item);
          count++;
        }
      }
      for (const item of obj.history) {
        if (item && item.key) {
          historyStore.put(item);
          count++;
        }
      }
      for (const item of obj.review) {
        if (item && item.key) {
          reviewStore.put(item);
          count++;
        }
      }

      const firstProfileId = obj.profiles[0] && obj.profiles[0].id ? obj.profiles[0].id : null;
      metaStore.put({
        key: "settings",
        currentProfileId: firstProfileId,
        lastExportAt: null,
        updatedAt: new Date().toISOString(),
      });

      tx.oncomplete = () => resolve(count);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
    });
  }

  const [existingProfiles, existingHistory, existingReview] = await Promise.all([
    dbGetAll("profiles"),
    dbGetAll("history"),
    dbGetAll("review"),
  ]);

  const profileMap = new Map(existingProfiles.map((p) => [p.id, p]));
  const historyMap = new Map(existingHistory.map((h) => [h.key, h]));
  const reviewMap = new Map(existingReview.map((r) => [r.key, r]));

  return new Promise((resolve, reject) => {
    const tx = db.transaction(["profiles", "history", "review"], "readwrite");
    const profilesStore = tx.objectStore("profiles");
    const historyStore = tx.objectStore("history");
    const reviewStore = tx.objectStore("review");

    let count = 0;

    for (const item of obj.profiles) {
      if (!item || !item.id) continue;
      const cur = profileMap.get(item.id);
      if (!cur || toTimestamp(item.updatedAt) > toTimestamp(cur.updatedAt)) {
        profilesStore.put(item);
        profileMap.set(item.id, item);
        count++;
      }
    }

    for (const item of obj.history) {
      if (!item || !item.key) continue;
      const cur = historyMap.get(item.key);
      if (!cur || toTimestamp(item.updatedAt) > toTimestamp(cur.updatedAt)) {
        historyStore.put(item);
        historyMap.set(item.key, item);
        count++;
      }
    }

    for (const item of obj.review) {
      if (!item || !item.key) continue;
      const cur = reviewMap.get(item.key);
      if (!cur || toTimestamp(item.updatedAt) > toTimestamp(cur.updatedAt)) {
        reviewStore.put(item);
        reviewMap.set(item.key, item);
        count++;
      }
    }

    tx.oncomplete = () => resolve(count);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
  });
}
