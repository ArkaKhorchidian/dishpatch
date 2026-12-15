// Privacy + judge-facing telemetry: hashed sender IDs, redacted turn log, Merry Shipmas unique-user ingest.

import crypto from 'node:crypto';

const secret = () => process.env.HASH_SECRET || process.env.LINQ_WEBHOOK_SECRET || 'dev-only-secret';

/** Stable, non-reversible ID for a phone number. Raw numbers never leave the server. */
export function senderId(handle) {
  return 'u_' + crypto.createHmac('sha256', secret()).update(String(handle)).digest('hex').slice(0, 24);
}

export function redact(text) {
  return String(text || '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '[phone]');
}

const TURN_LIMIT = 20;
export async function logTurn(store, turn) {
  const turns = (await store.get('turns')) || [];
  turns.unshift({
    at: new Date().toISOString(),
    from: turn.from,
    in: redact(turn.in).slice(0, 300),
    out: turn.out.map((t) => redact(t).slice(0, 600)),
    ms: turn.ms,
    model: turn.meta?.source === 'nebius' ? turn.meta.model : null,
    latency_ms: turn.meta?.latency_ms ?? null,
    channel: turn.channel,
  });
  await store.set('turns', turns.slice(0, TURN_LIMIT));
}

/** Report a unique outside user to Merry Shipmas (server-side only). Fires once per sender. */
export async function reportUser(store, handle) {
  const key = process.env.MS_INGEST_KEY;
  const project = process.env.MS_PROJECT_ID;
  if (!key || !project) return { skipped: true };
  const hashed = 'u_' + crypto.createHmac('sha256', key).update(`${project}:linq:${handle}`).digest('hex').slice(0, 24);
  const seenKey = `reported:${hashed}`;
  if (await store.get(seenKey)) return { skipped: 'already' };
  try {
    const res = await fetch('https://app.merryshipmas.com/api/v1/public/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MS-Ingest-Key': key },
      body: JSON.stringify({ project_id: project, channel: 'linq', hashed_person_id: hashed }),
    });
    if (res.ok) await store.set(seenKey, 1);
    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

export async function countUnique(store, id) {
  const stats = (await store.get('stats')) || { senders: [], messages: 0 };
  stats.messages++;
  if (!stats.senders.includes(id)) stats.senders.push(id);
  await store.set('stats', stats);
  return stats;
}
