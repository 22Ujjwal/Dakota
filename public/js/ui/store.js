/* Chats in IndexedDB (memory fallback); small settings in localStorage. */
const mem = new Map();
let dbPromise;

function db() {
  dbPromise ||= new Promise((resolve) => {
    try {
      const req = indexedDB.open('dakota', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('chats', { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbPromise;
}

async function tx(mode, fn) {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    const t = d.transaction('chats', mode);
    const req = fn(t.objectStore('chats'));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = t.onabort = () => resolve(null);
  });
}

export async function loadChats() {
  const list = (await tx('readonly', (s) => s.getAll())) || [...mem.values()];
  return list.sort((a, b) => b.updated - a.updated);
}
export async function saveChat(chat) {
  if (chat.temporary) return;
  mem.set(chat.id, chat);
  await tx('readwrite', (s) => s.put(chat));
}
export async function removeChat(id) {
  mem.delete(id);
  await tx('readwrite', (s) => s.delete(id));
}

const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(`dakota.${key}`)) ?? fallback; } catch { return fallback; }
};
const write = (key, value) => { try { localStorage.setItem(`dakota.${key}`, JSON.stringify(value)); } catch { /* private mode */ } };

export const settings = {
  speak: read('speak', false),
  sidebar: read('sidebar', true),
  memory: read('memory', []),
  set(key, value) { this[key] = value; write(key, value); },
  remember(facts) {
    const fresh = facts.filter((f) => typeof f === 'string' && f.trim() && !this.memory.includes(f));
    if (fresh.length) this.set('memory', [...this.memory, ...fresh].slice(-60));
    return fresh;
  },
};
