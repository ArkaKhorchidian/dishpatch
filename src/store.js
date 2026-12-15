// Tiny key-value store. Three backends:
//  - Upstash Redis (set UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN) — use this on serverless/ephemeral hosts
//  - JSON file in DATA_DIR (default ./data) — fine on Railway/Render/Fly with a volume
//  - memory (tests)

import fs from 'node:fs';
import path from 'node:path';

export function memoryStore() {
  const m = new Map();
  return {
    kind: 'memory',
    async get(k) { return m.has(k) ? structuredClone(m.get(k)) : null; },
    async set(k, v) { m.set(k, structuredClone(v)); },
    async del(k) { m.delete(k); },
  };
}

export function fileStore(dir = process.env.DATA_DIR || './data') {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'db.json');
  let db = {};
  try { db = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { db = {}; }
  let timer = null;
  const flush = () => {
    timer = null;
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, file);
  };
  const schedule = () => { if (!timer) timer = setTimeout(flush, 50); };
  process.on('exit', () => { if (timer) flush(); });
  return {
    kind: 'file',
    async get(k) { return k in db ? structuredClone(db[k]) : null; },
    async set(k, v) { db[k] = structuredClone(v); schedule(); },
    async del(k) { delete db[k]; schedule(); },
  };
}

export function upstashStore(url = process.env.UPSTASH_REDIS_REST_URL, token = process.env.UPSTASH_REDIS_REST_TOKEN) {
  const call = async (cmd) => {
    const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(cmd) });
    if (!res.ok) throw new Error(`upstash ${res.status}`);
    return (await res.json()).result;
  };
  return {
    kind: 'upstash',
    async get(k) { const v = await call(['GET', k]); return v == null ? null : JSON.parse(v); },
    async set(k, v) { await call(['SET', k, JSON.stringify(v)]); },
    async del(k) { await call(['DEL', k]); },
  };
}

export function defaultStore() {
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) return upstashStore();
  return fileStore();
}

// Serialize read-modify-write per key inside this process (one dinner, many guests texting at once).
const locks = new Map();
export async function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((r) => { release = r; });
  const chain = prev.then(() => gate);
  locks.set(key, chain);
  await prev;
  try { return await fn(); } finally {
    release();
    if (locks.get(key) === chain) locks.delete(key);
  }
}
