/**
 * Локальное хранилище: IndexedDB для пресетов и настроек.
 * Всё лежит на компьютере пользователя, никакой сети.
 */

const DB_NAME = 'otzvuk';
const DB_VERSION = 1;
const STORE_PRESETS = 'presets';
const STORE_KV = 'kv';

let dbPromise = null;
const memory = { presets: new Map(), kv: new Map() };

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB недоступен'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PRESETS)) db.createObjectStore(STORE_PRESETS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Не удалось открыть хранилище'));
  });
  return dbPromise;
}

function tx(store, mode = 'readonly') {
  return open().then((db) => db.transaction(store, mode).objectStore(store));
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function stripRuntime(preset) {
  const copy = { ...preset };
  delete copy._runtime;
  return copy;
}

export async function loadPresets() {
  try {
    const store = await tx(STORE_PRESETS);
    const all = await requestToPromise(store.getAll());
    return all.map((p) => ({ ...p, _runtime: null }));
  } catch (err) {
    console.warn('IndexedDB недоступен, работаем в памяти:', err.message);
    return [...memory.presets.values()];
  }
}

export async function savePreset(preset) {
  try {
    const store = await tx(STORE_PRESETS, 'readwrite');
    await requestToPromise(store.put(stripRuntime(preset)));
    memory.presets.set(preset.id, preset);
    return true;
  } catch (err) {
    console.warn('Не удалось сохранить пресет:', err.message);
    memory.presets.set(preset.id, preset);
    return false;
  }
}

export async function removePreset(id) {
  try {
    const store = await tx(STORE_PRESETS, 'readwrite');
    await requestToPromise(store.delete(id));
    memory.presets.delete(id);
  } catch {
    memory.presets.delete(id);
  }
}

export async function loadKV(key, fallback = null) {
  try {
    const store = await tx(STORE_KV);
    const value = await requestToPromise(store.get(key));
    return value === undefined ? fallback : value;
  } catch {
    return memory.kv.has(key) ? memory.kv.get(key) : fallback;
  }
}

export async function saveKV(key, value) {
  try {
    const store = await tx(STORE_KV, 'readwrite');
    await requestToPromise(store.put(value, key));
    memory.kv.set(key, value);
    return true;
  } catch {
    memory.kv.set(key, value);
    return false;
  }
}

export async function storageEstimate() {
  try {
    if (navigator.storage && navigator.storage.estimate) return await navigator.storage.estimate();
  } catch {
    /* ignore */
  }
  return null;
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch {
    /* ignore */
  }
  return false;
}
