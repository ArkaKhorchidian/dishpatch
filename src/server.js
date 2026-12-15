// Dishpatch HTTP server (no framework). Routes:
//   GET  /                companion page (START button, live Nebius badge, brain tester, turn mirror)
//   GET  /j/:code         invite page for a dinner (one-tap "DINNER CODE" text)
//   GET  /api/health      health + live model telemetry
//   GET  /api/turns       last 5 turns, redacted
//   GET  /api/stats       unique senders
//   POST /api/brain       web tester: same brain as iMessage, no texts sent
//   POST /webhooks/linq   Linq message.received webhook

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { handle } from './bot.js';
import { parseMessage, telemetry, hasNebius, checkModel } from './nebius.js';
import { verifyWebhook, parseInbound, sendText, startTyping } from './linq.js';
import { senderId, logTurn, reportUser, countUnique, redact } from './telemetry.js';
import { defaultStore } from './store.js';
import { boardData } from './rules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, '..', 'public');
const VERSION = process.env.APP_VERSION || '1.0.0';

const config = () => ({
  number: process.env.LINQ_PHONE_NUMBER || '',
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
});

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string';
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body, null, 2) : body);
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function smsHref(number, body) {
  return `sms:${number}?&body=${encodeURIComponent(body)}`;
}

function renderPage(file, vars) {
  let html = fs.readFileSync(path.join(PUBLIC, file), 'utf8');
  for (const [k, v] of Object.entries(vars)) html = html.split(`{{${k}}}`).join(v);
  return html;
}

function badge(meta) {
  if (meta?.source !== 'nebius') return { source: meta?.source || 'rules', model: null };
  return { source: 'nebius', model: meta.model, latency_ms: meta.latency_ms, tokens_per_sec: meta.tokens_per_sec };
}

// Simple per-IP rate limit for the public brain tester.
const hits = new Map();
function limited(ip, max = 30) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > max;
}

export function createApp({ store = defaultStore(), parse = parseMessage, linq = { sendText, startTyping }, verify = verifyWebhook } = {}) {
  async function processInbound(msg) {
    const t0 = Date.now();
    const id = senderId(msg.sender);
    if (msg.eventId) {
      const seenKey = `seen:${msg.eventId}`;
      if (await store.get(seenKey)) return { duplicate: true };
      await store.set(seenKey, 1);
    }
    linq.startTyping(msg.chatId);
    const { number, publicUrl } = config();
    let result;
    try {
      const text = msg.text || (msg.hasMedia ? '' : '');
      if (!text) {
        result = { replies: ["I can only read text for now. Tell me what you're bringing in words 🙂"], notify: [], meta: { source: 'rules' } };
      } else {
        result = await handle({ senderId: id, chatId: msg.chatId, text }, { store, parse, number, publicUrl });
      }
    } catch (err) {
      console.error('handle failed', err);
      result = { replies: ['Sorry, I hit a snag. Try that again in a sec?'], notify: [], meta: { source: 'error' } };
    }
    for (const [i, r] of result.replies.entries()) {
      try { await linq.sendText(msg.chatId, r, msg.messageId ? `${msg.messageId}:${i}` : undefined); } catch (e) { console.error('send failed', e.message); }
    }
    for (const n of result.notify) {
      try { await linq.sendText(n.chatId, n.text); } catch (e) { console.error('notify failed', e.message); }
    }
    const ms = Date.now() - t0;
    await logTurn(store, { from: id, in: msg.text, out: result.replies, ms, meta: result.meta, channel: 'imessage' });
    await countUnique(store, id);
    reportUser(store, msg.sender).catch(() => {});
    return { ...result, ms };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;
    try {
      if (req.method === 'GET' && p === '/') {
        const { number } = config();
        return send(res, 200, renderPage('index.html', {
          NUMBER: escapeHtml(number || '+1 (set LINQ_PHONE_NUMBER)'),
          START_HREF: escapeHtml(smsHref(number, 'START')),
          TRY_HREF: escapeHtml(smsHref(number, "mac and cheese, I'm vegetarian")),
          HOST_HREF: escapeHtml(smsHref(number, 'HOST')),
          MS_PROJECT: escapeHtml(process.env.MS_PROJECT_SLUG || ''),
          VIDEO_URL: escapeHtml(process.env.DEMO_VIDEO_URL || ''),
        }));
      }
      if (req.method === 'GET' && p.startsWith('/j/')) {
        const code = p.slice(3).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 14);
        const ev = code && (await store.get(`e:${code}`));
        const { number } = config();
        return send(res, ev ? 200 : 404, renderPage('join.html', {
          CODE: escapeHtml(code),
          TITLE: escapeHtml(ev ? `${ev.title} · ${ev.date}` : 'Dinner not found'),
          JOIN_HREF: escapeHtml(smsHref(number, `DINNER ${code}`)),
          NUMBER: escapeHtml(number),
          MS_PROJECT: escapeHtml(process.env.MS_PROJECT_SLUG || ''),
        }));
      }
      if (req.method === 'GET' && (p === '/api/health' || p === '/health')) {
        return send(res, 200, {
          ok: true,
          service: 'dishpatch',
          version: VERSION,
          time: new Date().toISOString(),
          store: store.kind,
          linq: { configured: Boolean(process.env.LINQ_API_KEY && process.env.LINQ_WEBHOOK_SECRET), number: config().number ? 'set' : 'missing' },
          nebius: {
            configured: hasNebius(),
            model: process.env.NEBIUS_MODEL_ID || null,
            calls: telemetry.calls,
            fallbacks: telemetry.fallbacks,
            last: telemetry.last,
          },
        });
      }
      if (req.method === 'GET' && p === '/api/turns') {
        const turns = ((await store.get('turns')) || []).slice(0, 5);
        return send(res, 200, { turns, note: 'Last 5 turns. Senders are HMAC-hashed; phone numbers and emails are redacted.' });
      }
      if (req.method === 'GET' && p === '/api/stats') {
        const stats = (await store.get('stats')) || { senders: [], messages: 0 };
        return send(res, 200, { unique_senders: stats.senders.length, messages: stats.messages });
      }
      if (req.method === 'POST' && p === '/api/brain') {
        const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
        if (limited(ip)) return send(res, 429, { error: 'slow down a little' });
        let body;
        try { body = JSON.parse((await readBody(req, 8 * 1024)).toString('utf8') || '{}'); } catch { return send(res, 400, { error: 'send JSON: {"text": "...", "session": "..."}' }); }
        const text = String(body.text || '').slice(0, 800);
        if (!text.trim()) return send(res, 400, { error: 'text is required' });
        const session = String(body.session || ip).slice(0, 64);
        const id = 'web_' + crypto.createHash('sha256').update(session).digest('hex').slice(0, 20);
        const t0 = Date.now();
        const { number, publicUrl } = config();
        const result = await handle({ senderId: id, chatId: null, text }, { store, parse, number, publicUrl });
        const ms = Date.now() - t0;
        await logTurn(store, { from: id, in: text, out: result.replies, ms, meta: result.meta, channel: 'web-tester' });
        let board = null;
        try {
          const who = await store.get(`p:${id}`);
          const ev = who?.eventCode && (await store.get(`e:${who.eventCode}`));
          if (ev) board = boardData(ev, { names: Boolean(ev.demo) || ev.hostId === id });
        } catch { /* the ticket is a nicety; replies still go out */ }
        return send(res, 200, { replies: result.replies, host_alerts: result.notify.map((n) => redact(n.text)), ms, badge: badge(result.meta), board });
      }
      if (req.method === 'POST' && p === '/webhooks/linq') {
        const raw = await readBody(req);
        const check = verify(req.headers, raw);
        if (!check.ok) return send(res, 401, { error: check.reason });
        let payload;
        try { payload = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'bad json' }); }
        const msg = parseInbound(payload);
        send(res, 200, { received: true }); // ack fast; Linq times out at 60s
        if (msg) processInbound(msg).catch((e) => console.error('process failed', e));
        return;
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: 'internal error' });
    }
  });

  return { server, processInbound, store };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { server } = createApp();
  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => {
    console.log(`Dishpatch listening on :${port}`);
    checkModel().then((r) => console.log('Nebius model check:', r)).catch(() => {});
  });
}
