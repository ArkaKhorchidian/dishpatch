// Linq Partner API v3: webhook verification (Standard Webhooks), inbound parsing, sending, typing.

import crypto from 'node:crypto';

const API = (process.env.LINQ_API_BASE || 'https://api.linqapp.com/api/partner').replace(/\/$/, '');
const TOLERANCE_S = 300;

/**
 * Verify a Standard Webhooks signature.
 * signed string = `${webhook-id}.${webhook-timestamp}.${rawBody}`, key = base64-decoded secret after `whsec_`.
 */
export function verifyWebhook(headers, rawBody, secret = process.env.LINQ_WEBHOOK_SECRET, now = Date.now()) {
  if (!secret) return { ok: false, reason: 'LINQ_WEBHOOK_SECRET not set' };
  const id = headers['webhook-id'];
  const ts = headers['webhook-timestamp'];
  const sigHeader = headers['webhook-signature'];
  if (!id || !ts || !sigHeader) return { ok: false, reason: 'missing webhook-* headers' };
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(now / 1000 - tsNum) > TOLERANCE_S) return { ok: false, reason: 'timestamp outside 300s window' };
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.`).update(rawBody).digest();
  for (const part of String(sigHeader).split(' ')) {
    const [ver, b64] = part.split(',');
    if (ver !== 'v1' || !b64) continue;
    const got = Buffer.from(b64, 'base64');
    if (got.length === expected.length && crypto.timingSafeEqual(got, expected)) return { ok: true, id };
  }
  return { ok: false, reason: 'bad signature' };
}

/** Normalize message.received payloads (2026-02-03 and 2025-01-01 shapes). Returns null if not an inbound text. */
export function parseInbound(payload) {
  if (!payload || payload.event_type !== 'message.received') return null;
  const d = payload.data || {};
  const msg = d.message || d;
  if (d.direction && d.direction !== 'inbound') return null;
  if (d.is_from_me === true || msg.is_from_me === true) return null;
  const parts = msg.parts || d.parts || [];
  const text = parts.filter((p) => p && p.type === 'text' && typeof p.value === 'string').map((p) => p.value).join('\n').trim();
  const hasMedia = parts.some((p) => p && p.type === 'media');
  const sender = d.sender_handle?.handle || d.from || msg.sender_handle?.handle || null;
  const chatId = d.chat?.id || d.chat_id || msg.chat_id || null;
  if (!sender || !chatId) return null;
  return { eventId: payload.event_id || null, messageId: msg.id || d.id || null, chatId, sender, text, hasMedia };
}

async function call(path, body, { method = 'POST' } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.LINQ_API_KEY}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`linq ${method} ${path} ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

export async function sendText(chatId, text, idempotencyKey) {
  const message = { parts: [{ type: 'text', value: text }] };
  if (idempotencyKey) message.idempotency_key = idempotencyKey;
  return call(`/v3/chats/${encodeURIComponent(chatId)}/messages`, { message });
}

export async function startTyping(chatId) {
  try { await call(`/v3/chats/${encodeURIComponent(chatId)}/typing`); } catch { /* typing is cosmetic */ }
}
